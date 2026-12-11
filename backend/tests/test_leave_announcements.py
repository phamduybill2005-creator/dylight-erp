"""Kiểm thử API Thông báo nghỉ phép chung (/leave/announcements).

Chạy từ backend:
    python -m unittest tests.test_leave_announcements -v
"""
import os
import unittest
from datetime import date

os.environ["DATABASE_URL"] = "sqlite+pysqlite:///:memory:"
os.environ["DEBUG"] = "true"

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.database import Base, get_db
from app.deps import get_current_user
from app.models import Company, LeaveAnnouncement, Notification, User, UserRole
from app.routers import leave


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
