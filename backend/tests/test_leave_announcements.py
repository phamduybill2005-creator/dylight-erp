"""Kiểm thử API Thông báo nghỉ phép chung (/leave/announcements).

Chạy từ backend:
    python -m unittest tests.test_leave_announcements -v
"""
import os
import json
import unittest
from datetime import date, timedelta

os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["DEBUG"] = "true"
os.environ["ZALO_ENABLED"] = "false"

import httpx
from cryptography.fernet import Fernet
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.config import Settings
from app.database import Base, get_db
from app.deps import get_current_user
from app.models import Company, LeaveAnnouncement, Notification, User, UserRole
from app.routers import leave
from app.services.leave_zalo_service import LeaveZaloService
from app.services.zalo_oauth_service import ZaloOAuthService
from app.services.zalo_repository import utc_now
from app.zalo_models import ZaloOACredential


class LeaveAnnouncementsTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine, expire_on_commit=False)
        self.db = self.sessions()

        self.company = Company(name="Dosco", code="DOSCO")
        self.other_company = Company(name="Other", code="OTHER")
        self.db.add_all([self.company, self.other_company])
        self.db.flush()

        def mk_user(name, role=UserRole.FIELD_STAFF, department=None, **extra):
            return User(
                company_id=extra.pop("company_id", self.company.id),
                email=f"{name}@example.com",
                full_name=name,
                hashed_password="unused",
                role=role,
                department=department,
                **extra,
            )

        self.director = mk_user("director", UserRole.DIRECTOR, "Ban Giám đốc")
        self.admin = mk_user("admin", UserRole.ADMIN, "Hệ thống")
        self.manager = mk_user("manager", UserRole.MANAGER, "Phòng BIM")
        self.manager_mid = mk_user("manager_mid", UserRole.MANAGER_MID, "Phòng AI")
        self.staff_bim = mk_user("staff_bim", UserRole.FIELD_STAFF, "Phòng BIM")
        self.staff_multi = mk_user("staff_multi", UserRole.FIELD_STAFF, "Phòng AI, phòng BIM")
        self.staff_map = mk_user("staff_map", UserRole.FIELD_STAFF, "Phòng Bản đồ")
        self.inactive_bim = mk_user("inactive_bim", UserRole.FIELD_STAFF, "Phòng BIM", is_active=False)
        self.unapproved_bim = mk_user("unapproved_bim", UserRole.FIELD_STAFF, "Phòng BIM", is_approved=False)
        self.other_company_user = mk_user(
            "other_user", UserRole.DIRECTOR, "Phòng BIM", company_id=self.other_company.id
        )

        self.db.add_all([
            self.director,
            self.admin,
            self.manager,
            self.manager_mid,
            self.staff_bim,
            self.staff_multi,
            self.staff_map,
            self.inactive_bim,
            self.unapproved_bim,
            self.other_company_user,
        ])
        self.db.commit()

        self.current_user = self.director
        self.app = FastAPI()
        self.app.include_router(leave.router)
        self.app.dependency_overrides[get_db] = lambda: self.db
        self.app.dependency_overrides[get_current_user] = lambda: self.current_user
        self.client = TestClient(self.app)

    def tearDown(self):
        self.client.close()
        self.db.close()
        self.engine.dispose()

    def test_only_director_and_admin_can_create_and_delete(self):
        payload = {
            "title": "Nghỉ lễ 30/4",
            "from_date": "2026-04-30",
            "to_date": "2026-05-01",
            "leave_type": "FULL",
            "target_scope": "COMPANY",
            "departments": [],
        }
        for role_user in [self.manager, self.manager_mid, self.staff_bim]:
            self.current_user = role_user
            res = self.client.post("/leave/announcements", json=payload)
            self.assertEqual(res.status_code, 403, f"Role {role_user.role} should be forbidden")

        # Director creates
        self.current_user = self.director
        res_dir = self.client.post("/leave/announcements", json=payload)
        self.assertEqual(res_dir.status_code, 201, res_dir.text)
        ann_id = res_dir.json()["id"]

        # Admin also creates
        self.current_user = self.admin
        res_adm = self.client.post("/leave/announcements", json=payload)
        self.assertEqual(res_adm.status_code, 201, res_adm.text)

        # Non-director cannot delete
        for role_user in [self.manager, self.manager_mid, self.staff_bim]:
            self.current_user = role_user
            res_del = self.client.delete(f"/leave/announcements/{ann_id}")
            self.assertEqual(res_del.status_code, 403)

        # Admin can delete
        self.current_user = self.admin
        res_del_ok = self.client.delete(f"/leave/announcements/{ann_id}")
        self.assertEqual(res_del_ok.status_code, 200)

    def test_company_wide_announcement_notifies_active_approved_company_users(self):
        self.current_user = self.director
        res = self.client.post(
            "/leave/announcements",
            json={
                "title": "Nghỉ mát toàn công ty",
                "from_date": "2026-12-20",
                "to_date": "2026-12-22",
                "leave_type": "FULL",
                "target_scope": "COMPANY",
                "departments": ["ignored"],
                "note": "Tập trung 6h sáng tại văn phòng",
            },
        )
        self.assertEqual(res.status_code, 201, res.text)
        data = res.json()
        self.assertEqual(data["target_scope"], "COMPANY")
        self.assertEqual(data["departments"], [])
        self.assertEqual(data["days"], 3.0)
        # Active approved users in company excluding director:
        # admin, manager, manager_mid, staff_bim, staff_multi, staff_map = 6
        self.assertEqual(data["notified_count"], 6)

        recipient_ids = {n.recipient_id for n in self.db.query(Notification).all()}
        self.assertEqual(
            recipient_ids,
            {
                self.admin.id,
                self.manager.id,
                self.manager_mid.id,
                self.staff_bim.id,
                self.staff_multi.id,
                self.staff_map.id,
            },
        )

    def test_department_announcement_targets_only_matching_departments(self):
        self.current_user = self.director
        res = self.client.post(
            "/leave/announcements",
            json={
                "title": "Nghỉ bù phòng BIM",
                "from_date": "2026-12-15",
                "to_date": "2026-12-15",
                "leave_type": "AFTERNOON",
                "target_scope": "DEPARTMENTS",
                "departments": ["Phòng BIM", "phòng   bim", "Phòng AI"],
            },
        )
        self.assertEqual(res.status_code, 201, res.text)
        data = res.json()
        self.assertEqual(data["departments"], ["Phòng BIM", "Phòng AI"])
        self.assertEqual(data["days"], 0.5)
        # Matching active approved users: manager (BIM), manager_mid (AI), staff_bim (BIM), staff_multi (AI, BIM)
        self.assertEqual(data["notified_count"], 4)

        recipient_ids = {n.recipient_id for n in self.db.query(Notification).all()}
        self.assertEqual(
            recipient_ids,
            {self.manager.id, self.manager_mid.id, self.staff_bim.id, self.staff_multi.id},
        )

    def test_list_filters_by_company_and_user_departments(self):
        self.db.add_all([
            LeaveAnnouncement(
                company_id=self.company.id,
                created_by_id=self.director.id,
                title="Cả công ty",
                from_date=date(2026, 12, 25),
                to_date=date(2026, 12, 25),
                leave_type="FULL",
                target_scope="COMPANY",
                departments=[],
            ),
            LeaveAnnouncement(
                company_id=self.company.id,
                created_by_id=self.director.id,
                title="Riêng BIM",
                from_date=date(2026, 12, 18),
                to_date=date(2026, 12, 18),
                leave_type="MORNING",
                target_scope="DEPARTMENTS",
                departments=["Phòng BIM"],
            ),
            LeaveAnnouncement(
                company_id=self.other_company.id,
                created_by_id=self.other_company_user.id,
                title="Công ty khác",
                from_date=date(2026, 12, 25),
                to_date=date(2026, 12, 25),
                leave_type="FULL",
                target_scope="COMPANY",
                departments=[],
            ),
        ])
        self.db.commit()

        # Director sees both company announcements, never other company
        self.current_user = self.director
        titles_dir = [x["title"] for x in self.client.get("/leave/announcements").json()]
        self.assertEqual(titles_dir, ["Cả công ty", "Riêng BIM"])

        # BIM staff sees both
        self.current_user = self.staff_bim
        titles_bim = [x["title"] for x in self.client.get("/leave/announcements").json()]
        self.assertEqual(titles_bim, ["Cả công ty", "Riêng BIM"])

        # Bản đồ staff sees only company-wide
        self.current_user = self.staff_map
        titles_map = [x["title"] for x in self.client.get("/leave/announcements").json()]
        self.assertEqual(titles_map, ["Cả công ty"])

    def test_validation_rejects_bad_inputs(self):
        self.current_user = self.director
        bad_cases = [
            {"title": "   ", "from_date": "2026-12-15", "to_date": "2026-12-15", "leave_type": "FULL", "target_scope": "COMPANY", "departments": []},
            {"title": "Nghỉ", "from_date": "2026-12-20", "to_date": "2026-12-15", "leave_type": "FULL", "target_scope": "COMPANY", "departments": []},
            {"title": "Nghỉ", "from_date": "2026-12-15", "to_date": "2026-12-15", "leave_type": "LATE_MORNING", "target_scope": "COMPANY", "departments": []},
            {"title": "Nghỉ", "from_date": "2026-12-15", "to_date": "2026-12-15", "leave_type": "FULL", "target_scope": "UNKNOWN", "departments": []},
            {"title": "Nghỉ", "from_date": "2026-12-15", "to_date": "2026-12-15", "leave_type": "FULL", "target_scope": "DEPARTMENTS", "departments": []},
        ]
        for body in bad_cases:
            res = self.client.post("/leave/announcements", json=body)
            self.assertEqual(res.status_code, 400, f"Expected 400 for {body}, got {res.status_code}")

    def test_delete_missing_or_other_company_returns_404(self):
        other_ann = LeaveAnnouncement(
            company_id=self.other_company.id,
            created_by_id=self.other_company_user.id,
            title="Khác công ty",
            from_date=date(2026, 12, 25),
            to_date=date(2026, 12, 25),
            leave_type="FULL",
            target_scope="COMPANY",
            departments=[],
        )
        self.db.add(other_ann)
        self.db.commit()

        self.current_user = self.director
        self.assertEqual(self.client.delete("/leave/announcements/99999").status_code, 404)
        self.assertEqual(self.client.delete(f"/leave/announcements/{other_ann.id}").status_code, 404)


class LeaveAnnouncementZaloTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(self.engine)
        self.sessions = sessionmaker(bind=self.engine, expire_on_commit=False)
        self.db = self.sessions()

        self.company = Company(name="Dosco", code="DOSCO-ZALO")
        self.db.add(self.company)
        self.db.flush()

        self.director = User(
            company_id=self.company.id,
            email="director@example.com",
            full_name="Giám Đốc",
            role=UserRole.DIRECTOR,
            hashed_password="unused",
        )
        self.staff = User(
            company_id=self.company.id,
            email="staff@example.com",
            full_name="Nhân Viên BIM",
            role=UserRole.FIELD_STAFF,
            department="Phòng BIM",
            hashed_password="unused",
        )
        self.db.add_all([self.director, self.staff])
        self.db.commit()

        self.config = Settings(
            _env_file=None,
            ZALO_ENABLED=True,
            ZALO_COMPANY_ID=self.company.id,
            ZALO_APP_ID="123456",
            ZALO_OA_ID="987654",
            ZALO_APP_SECRET="synthetic-secret",
            ZALO_TOKEN_ENCRYPTION_KEY=Fernet.generate_key().decode(),
            ZALO_GMF_GROUP_ID="synthetic-group",
        )
        self.requests = []
        self.handler = self._ok_response
        self.http = httpx.Client(transport=httpx.MockTransport(self._dispatch))
        self.oauth = ZaloOAuthService(self.db, self.config, self.http)
        repo = self.oauth.repository()
        self.db.add(
            ZaloOACredential(
                company_id=self.company.id,
                app_id="123456",
                oa_id="987654",
                **repo._token_values(
                    "synthetic-access", "synthetic-refresh", utc_now() + timedelta(hours=1)
                ),
            )
        )
        self.db.commit()

        app = FastAPI()
        app.include_router(leave.router)
        app.dependency_overrides[get_db] = lambda: self.db
        app.dependency_overrides[get_current_user] = lambda: self.director
        app.dependency_overrides[leave.get_leave_zalo_service] = lambda: LeaveZaloService(self.oauth)
        self.client = TestClient(app, raise_server_exceptions=False)

    def tearDown(self):
        self.client.close()
        self.http.close()
        self.db.close()
        self.engine.dispose()

    def _dispatch(self, request):
        with self.sessions() as check_db:
            self.assertGreater(check_db.query(LeaveAnnouncement).count(), 0)
            self.assertGreater(check_db.query(Notification).count(), 0)
        self.requests.append(request)
        return self.handler(request)

    def _ok_response(self, request):
        self.assertEqual(request.url.path, "/v3.0/oa/group/message")
        self.assertEqual(request.headers["access_token"], "synthetic-access")
        return httpx.Response(
            200,
            json={"error": 0, "data": {"message_id": "msg-1", "group_id": "synthetic-group"}},
        )

    def test_announcement_sends_formatted_zalo_group_message_after_commit(self):
        res = self.client.post(
            "/leave/announcements",
            json={
                "title": "Nghỉ lễ 30/4 - 1/5",
                "from_date": "2026-04-30",
                "to_date": "2026-05-01",
                "leave_type": "FULL",
                "target_scope": "DEPARTMENTS",
                "departments": ["Phòng BIM"],
                "note": "Bàn giao trước khi nghỉ",
            },
        )
        self.assertEqual(res.status_code, 201, res.text)
        body = res.json()
        self.assertEqual(body["zalo"], {"status": "sent"})
        self.assertEqual(body["notified_count"], 1)
        self.assertEqual(len(self.requests), 1)
        sent_payload = json.loads(self.requests[0].content)
        expected_text = (
            "[THÔNG BÁO NGHỈ PHÉP CHUNG DOSCO]\n\n"
            "Phạm vi: Phòng BIM\n"
            "Tiêu đề: Nghỉ lễ 30/4 - 1/5\n"
            "Từ ngày: 30/04/2026\n"
            "Đến ngày: 01/05/2026\n"
            "Thời gian nghỉ: Cả ngày\n"
            "Ghi chú: Bàn giao trước khi nghỉ\n"
            "Người gửi: Giám Đốc\n\n"
            "Xem lịch nghỉ: https://erp.dosco.vn/leave"
        )
        self.assertEqual(
            sent_payload,
            {"recipient": {"group_id": "synthetic-group"}, "message": {"text": expected_text}},
        )

    def test_zalo_timeout_preserves_erp_announcement_without_secret_leak(self):
        def timeout(request):
            raise httpx.ReadTimeout("synthetic-access", request=request)

        self.handler = timeout
        res = self.client.post(
            "/leave/announcements",
            json={
                "title": "Nghỉ mát toàn công ty",
                "from_date": "2026-07-10",
                "to_date": "2026-07-12",
                "leave_type": "FULL",
                "target_scope": "COMPANY",
                "departments": [],
            },
        )
        self.assertEqual(res.status_code, 201, res.text)
        self.assertEqual(res.json()["zalo"], {"status": "failed", "reason": "send_failed"})
        self.assertEqual(self.db.query(LeaveAnnouncement).count(), 1)
        self.assertNotIn("synthetic-access", res.text)
        self.assertNotIn("synthetic-secret", res.text)

    def test_disabled_zalo_skips_http_while_saving_announcement(self):
        self.config.ZALO_ENABLED = False
        res = self.client.post(
            "/leave/announcements",
            json={
                "title": "Nghỉ bù",
                "from_date": "2026-08-01",
                "to_date": "2026-08-01",
                "leave_type": "MORNING",
                "target_scope": "COMPANY",
                "departments": [],
            },
        )
        self.assertEqual(res.status_code, 201, res.text)
        self.assertEqual(res.json()["zalo"], {"status": "skipped", "reason": "disabled"})
        self.assertEqual(self.requests, [])
