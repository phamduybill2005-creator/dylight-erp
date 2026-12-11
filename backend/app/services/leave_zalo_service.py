"""One GMF text message after a leave submission, decision, or general announcement has committed."""
from collections.abc import Callable
from urllib.parse import urlsplit

from fastapi import Depends
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import LeaveStatus
from app.schemas import LeaveAnnouncementOut, LeaveOut
from app.services.zalo_oa_service import ZaloOAService
from app.services.zalo_oauth_service import ZaloOAuthService

_LEAVE_TYPE_LABELS = {
    "FULL": "Cả ngày",
    "MORNING": "Buổi sáng",
    "AFTERNOON": "Buổi chiều",
    "LATE": "Đi muộn sáng",
    "LATE_MORNING": "Đi muộn sáng",
    "LATE_AFTERNOON": "Đi muộn chiều",
}


class LeaveZaloService:
    def __init__(self, oauth: ZaloOAuthService):
        self.oauth = oauth
        self.oa = ZaloOAService(oauth)

    def send_request(self, leave: LeaveOut) -> dict:
        return self._send(leave, decided=False)

    def send_decision(self, leave: LeaveOut) -> dict:
        if leave.source not in (None, "LEAVE"):
            return {"status": "skipped", "reason": "not_leave_request"}
        if leave.status not in (LeaveStatus.APPROVED, LeaveStatus.REJECTED):
            return {"status": "skipped", "reason": "not_decided"}
        return self._send(leave, decided=True)

    def send_announcement(self, announcement: LeaveAnnouncementOut) -> dict:
        kind = (announcement.leave_type or "FULL").upper()
        label = _LEAVE_TYPE_LABELS.get(kind, announcement.leave_type or "Cả ngày")
        scope = (
            "Cả công ty"
            if (announcement.target_scope or "COMPANY").upper() == "COMPANY"
            else ", ".join(announcement.departments or [])
        )
        note_line = f"\nGhi chú: {announcement.note}" if announcement.note else ""

        def build_message(origin: str) -> str:
            return (
                "[THÔNG BÁO NGHỈ PHÉP CHUNG DOSCO]\n\n"
                f"Phạm vi: {scope}\n"
                f"Tiêu đề: {announcement.title}\n"
                f"Từ ngày: {announcement.from_date:%d/%m/%Y}\n"
                f"Đến ngày: {announcement.to_date:%d/%m/%Y}\n"
                f"Thời gian nghỉ: {label}{note_line}\n"
                f"Người gửi: {announcement.created_by_name or 'Ban Giám đốc'}\n\n"
                f"Xem lịch nghỉ: {origin}/leave"
            )

        return self._send_group_message(announcement.company_id, build_message)

    def _send(self, leave: LeaveOut, *, decided: bool) -> dict:
        kind = (leave.leave_type or "FULL").upper()
        late = kind.startswith("LATE")
        # Existing API accepts legacy types; do not invent a different form value.
        label = _LEAVE_TYPE_LABELS.get(kind, leave.leave_type or "Cả ngày")
        heading = "[KẾT QUẢ ĐƠN XIN NGHỈ DOSCO]" if decided else "[ĐƠN XIN NGHỈ DOSCO]"
        status = ("Đã duyệt" if leave.status == LeaveStatus.APPROVED else "Từ chối") if decided else "Chờ duyệt"
        actor = f"\nNgười xử lý: {leave.decided_by_name or 'Quản lý'}" if decided else ""
        link_label = "Xem đơn" if decided else "Xem và xử lý đơn"

        def build_message(origin: str) -> str:
            link = f"{origin}/leave?request_id={leave.id}"
            return (
                f"{heading}\n\n"
                f"Người gửi: {leave.user_name or 'Nhân sự'}\n"
                f"Từ ngày: {leave.from_date:%d/%m/%Y}\nĐến ngày: {leave.to_date:%d/%m/%Y}\n"
                f"{'Buổi đi muộn' if late else 'Thời gian nghỉ'}: {label}\n"
                f"Lý do: {leave.reason or ''}\nNghỉ phép: {'Đi muộn' if late else 'Nghỉ'}\n"
                f"Trạng thái: {status}{actor}\n\n{link_label}: {link}"
            )

        return self._send_group_message(leave.company_id, build_message)

    def _send_group_message(self, company_id: int, build_message: Callable[[str], str]) -> dict:
        config = self.oauth.config
        if not config.ZALO_ENABLED:
            return {"status": "skipped", "reason": "disabled"}
        if company_id != config.ZALO_COMPANY_ID:
            return {"status": "skipped", "reason": "company_not_configured"}
        group_id = config.ZALO_GMF_GROUP_ID.strip()
        if not group_id:
            return {"status": "skipped", "reason": "group_not_configured"}
        try:
            # Validate the configured trusted origin; never use a request Host header.
            self.oauth.repository()
            callback = urlsplit(config.ZALO_OA_CALLBACK_URL)
            origin = f"{callback.scheme}://{callback.netloc}"
            self.oa.send_gmf_message(group_id, build_message(origin))
        except Exception:
            # ERP data has committed; never return/log provider or DB exception contents.
            try:
                self.oauth.db.rollback()
            except Exception:
                pass
            return {"status": "failed", "reason": "send_failed"}
        return {"status": "sent"}


def get_leave_zalo_service(db: Session = Depends(get_db)) -> LeaveZaloService:
    return LeaveZaloService(ZaloOAuthService(db))
