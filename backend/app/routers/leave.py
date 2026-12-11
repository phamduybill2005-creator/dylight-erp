"""
Router Nghỉ phép (Leave) — nhân viên xin nghỉ, quản lý trực tiếp / Giám đốc duyệt.
"""
import calendar
from datetime import date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, update
from sqlalchemy.orm import Session

from app.audit import log_activity
from app.config import settings
from app.events import publish
from app.database import get_db, vn_now
from app.deps import get_current_user, require_roles
from app.models import LeaveAnnouncement, LeaveRequest, LeaveStatus, User, UserRole
from app.notify import leadership_of, notify
from app.schemas import (
    LeaveAnnouncementCreate,
    LeaveAnnouncementCreatedOut,
    LeaveAnnouncementOut,
    LeaveCreate,
    LeaveCreatedOut,
    LeaveDecision,
    LeaveOut,
    StudentWeekSchedulePayload,
)
from app.services.leave_zalo_service import LeaveZaloService, get_leave_zalo_service

router = APIRouter(prefix="/leave", tags=["Nghỉ phép"])

_MANAGER_ROLES = (UserRole.MANAGER, UserRole.DIRECTOR)

_WEEK_LOCKED_MSG = (
    "Tuần này đã bắt đầu nên không thể đăng ký hoặc thay đổi lịch nữa. "
    "Chỉ Quản trị hệ thống mới có quyền sửa."
)


def _student_week_locked(day: date, user: User) -> bool:
    """Tuần (Thứ Hai → Chủ nhật) chứa `day` đã BẮT ĐẦU theo giờ Việt Nam chưa.

    Chốt với chủ doanh nghiệp: hễ thời gian đã sang tuần đó thì lịch sinh viên của
    tuần đó bị khóa — không đăng ký lại, không sửa, không xóa — CHỈ Quản trị hệ thống
    (ADMIN) mới được thay đổi. Quản lý/Giám đốc cũng bị khóa như nhân viên.
    Frontend có bản sao `isStudentWeekLocked` để khóa giao diện; đây là chốt chặn thật.
    """
    if user.role == UserRole.ADMIN:
        return False
    week_start = day - timedelta(days=day.weekday())
    return week_start <= vn_now().date()

# ---------------- Thông báo cho đơn nghỉ ----------------
_LEAVE_TYPE_VI = {
    "FULL": "nghỉ cả ngày",
    "MORNING": "nghỉ buổi sáng",
    "AFTERNOON": "nghỉ buổi chiều",
    "LATE": "đi muộn",
    "LATE_MORNING": "đi muộn buổi sáng",
    "LATE_AFTERNOON": "đi muộn buổi chiều",
}


def _is_late(rec: LeaveRequest) -> bool:
    return (rec.leave_type or "").upper().startswith("LATE")


def _kind_vi(rec: LeaveRequest) -> str:
    return _LEAVE_TYPE_VI.get((rec.leave_type or "FULL").upper(), "nghỉ phép")


def _when_vi(rec: LeaveRequest) -> str:
    if rec.from_date == rec.to_date:
        return f"{rec.from_date:%d/%m/%Y}"
    return f"{rec.from_date:%d/%m/%Y} – {rec.to_date:%d/%m/%Y}"


def _notify_new_leave(db: Session, rec: LeaveRequest, sender: User) -> None:
    """Có đơn mới -> báo cho Giám đốc / Quản trị hệ thống / Quản lý cấp cao.

    Chỉ 3 cấp này, vì họ là người duyệt. Người gửi đơn không tự nhận thông báo
    của chính mình (trường hợp lãnh đạo tự xin nghỉ).
    """
    recipients = leadership_of(db, rec.company_id, exclude_user_id=rec.user_id)
    name = rec.user_name or "Nhân sự"
    viec = "xin đi muộn" if _is_late(rec) else "xin nghỉ phép"
    dong = [f"{name} {viec}: {_kind_vi(rec)} ({_when_vi(rec)})."]
    if rec.reason:
        dong.append(f"Lý do: {rec.reason}")
    dong.append("Vào mục Nghỉ phép để duyệt đơn.")
    notify(db, rec.company_id, recipients, f"{name} {viec}", "\n".join(dong),
           sender_id=sender.id)


def _notify_leave_decided(db: Session, rec: LeaveRequest, decider: User) -> None:
    """Duyệt / từ chối xong -> báo lại cho chính người làm đơn."""
    if rec.user_id == decider.id:      # tự duyệt đơn của mình thì khỏi tự báo
        return
    don = "Đơn đi muộn" if _is_late(rec) else "Đơn nghỉ phép"
    approved = rec.status == LeaveStatus.APPROVED
    title = f"{don} đã được duyệt" if approved else f"{don} bị từ chối"
    ket_qua = "đã được" if approved else "bị"
    body = (f"{don} của bạn ({_kind_vi(rec)}, {_when_vi(rec)}) "
            f"{ket_qua} {decider.full_name} {'duyệt' if approved else 'từ chối'}.")
    notify(db, rec.company_id, [rec.user_id], title, body, sender_id=decider.id)


@router.post("", response_model=LeaveCreatedOut, status_code=201)
def create_leave(payload: LeaveCreate, db: Session = Depends(get_db), current: User = Depends(get_current_user),
                 zalo: LeaveZaloService = Depends(get_leave_zalo_service)):
    if payload.to_date < payload.from_date:
        raise HTTPException(400, "Ngày kết thúc phải sau ngày bắt đầu.")
    now = vn_now()
    if payload.from_date > now.date() + timedelta(days=3):
        raise HTTPException(
            400, "Chỉ được gửi đơn trước tối đa 3 ngày tính theo ngày bắt đầu nghỉ.",
        )
    if payload.allowed_arrival_time:
        kind = (payload.leave_type or "FULL").upper()
        minute = int(payload.allowed_arrival_time[:2]) * 60 + int(payload.allowed_arrival_time[3:])
        if kind not in ("LATE", "LATE_MORNING", "LATE_AFTERNOON"):
            raise HTTPException(400, "Chỉ đơn đi muộn mới có giờ được phép đến.")
        if ((kind in ("LATE", "LATE_MORNING") and minute > settings.MORNING_END_MIN)
                or (kind == "LATE_AFTERNOON" and minute <= settings.MORNING_END_MIN)):
            raise HTTPException(400, "Giờ được phép đến phải thuộc buổi xin đi muộn.")

    # QUY TẮC 19H (mọi loại nghỉ + đi muộn): đơn nghỉ bắt đầu ngày N phải gửi
    # TRƯỚC 19:00 ngày N-1. Gửi sau mốc đó (kể cả xin cho chính hôm nay hay
    # ngày đã qua) thì nghiễm nhiên không được xét duyệt -> chặn ngay khi gửi,
    # báo rõ lý do thay vì để đơn treo rồi bị từ chối.
    # (Đăng ký lịch sinh viên đi endpoint riêng /leave/student-schedule, KHÔNG
    # dính luật này.)
    deadline = datetime.combine(payload.from_date - timedelta(days=1), time(19, 0))
    if now >= deadline:
        raise HTTPException(
            400,
            f"Đơn nghỉ ngày {payload.from_date.strftime('%d/%m/%Y')} phải gửi trước "
            f"19h ngày {deadline.strftime('%d/%m/%Y')}. Đã quá hạn nên đơn không được "
            "xét duyệt — vui lòng liên hệ trực tiếp quản lý.",
        )

    rec = LeaveRequest(company_id=current.company_id, user_id=current.id, source="LEAVE", **payload.model_dump())
    db.add(rec)
    db.commit()
    db.refresh(rec)
    _notify_new_leave(db, rec, current)
    # Bảng "Đơn chờ duyệt" của sếp hiện thêm dòng mới ngay, không phải chờ nhịp.
    publish(current.company_id, "leave")
    # Snapshot before OAuth can rollback/expire the ORM session on provider failure.
    saved = LeaveOut.model_validate(rec)
    return LeaveCreatedOut(**saved.model_dump(), zalo=zalo.send_request(saved))


@router.get("/me", response_model=list[LeaveOut])
def my_leaves(db: Session = Depends(get_db), current: User = Depends(get_current_user)):
    """Chỉ lấy các đơn xin nghỉ phép được tạo trong mục Nghỉ phép (loại bỏ đơn đăng ký lịch làm việc)."""
    from sqlalchemy import or_
    return (
        db.query(LeaveRequest)
        .filter(
            LeaveRequest.user_id == current.id,
            LeaveRequest.from_date >= date(2026, 9, 1),
            or_(LeaveRequest.source == "LEAVE", LeaveRequest.source.is_(None)),
        )
        .order_by(LeaveRequest.from_date.desc())
        .all()
    )


@router.get("/decided-by-me", response_model=list[LeaveOut])
def leaves_decided_by_me(
    db: Session = Depends(get_db),
    current: User = Depends(require_roles(*_MANAGER_ROLES)),
):
    """Các đơn CHÍNH NGƯỜI ĐANG ĐĂNG NHẬP đã duyệt — để tra lại mình đã đồng ý gì.

    Chỉ lấy đơn tạo từ mục Nghỉ phép (bỏ đơn đăng ký lịch sinh viên, vì loại đó
    tự duyệt hàng loạt nên lẫn vào sẽ nhiễu).
    """
    from sqlalchemy import or_
    return (
        db.query(LeaveRequest)
        .filter(
            LeaveRequest.company_id == current.company_id,
            LeaveRequest.decided_by_id == current.id,
            LeaveRequest.status == LeaveStatus.APPROVED,
            or_(LeaveRequest.source == "LEAVE", LeaveRequest.source.is_(None)),
            LeaveRequest.source != "SCHEDULE",
        )
        .order_by(LeaveRequest.decided_at.desc().nullslast(), LeaveRequest.from_date.desc())
        .all()
    )


@router.get("/approved", response_model=list[LeaveOut])
def get_all_approved_leaves(
    from_date: date | None = None,
    to_date: date | None = None,
    month: str | None = None,  # Định dạng YYYY-MM
    db: Session = Depends(get_db),
    current: User = Depends(require_roles(UserRole.DIRECTOR)),
):
    """Tất cả các đơn nghỉ phép đã duyệt toàn công ty (Chỉ dành cho Giám đốc và Admin).
    Hỗ trợ lọc theo khoảng ngày (from_date, to_date) hoặc theo tháng (month=YYYY-MM).
    Chỉ lấy các đơn tạo trong mục Nghỉ phép (loại bỏ đơn đăng ký lịch sinh viên) từ T9/2026 trở đi.
    """
    from sqlalchemy import or_
    MIN_DATE = date(2026, 9, 1)
    q = db.query(LeaveRequest).filter(
        LeaveRequest.company_id == current.company_id,
        LeaveRequest.status == LeaveStatus.APPROVED,
        LeaveRequest.from_date >= MIN_DATE,
        or_(LeaveRequest.source == "LEAVE", LeaveRequest.source.is_(None)),
        LeaveRequest.source != "SCHEDULE",
    )

    if month:
        try:
            parts = month.split("-")
            y, m = int(parts[0]), int(parts[1])
            _, last_day = calendar.monthrange(y, m)
            m_start = date(y, m, 1)
            m_end = date(y, m, last_day)
            q = q.filter(LeaveRequest.from_date <= m_end, LeaveRequest.to_date >= m_start)
        except Exception:
            pass
    elif from_date and to_date:
        q = q.filter(LeaveRequest.from_date <= to_date, LeaveRequest.to_date >= from_date)
    elif from_date:
        q = q.filter(LeaveRequest.to_date >= from_date)
    elif to_date:
        q = q.filter(LeaveRequest.from_date <= to_date)

    return q.order_by(
        LeaveRequest.from_date.desc(),
        func.coalesce(LeaveRequest.decided_at, LeaveRequest.created_at).desc(),
        LeaveRequest.id.desc(),
    ).all()


@router.get("", response_model=list[LeaveOut])
def list_leaves(
    status: LeaveStatus | None = None,
    db: Session = Depends(get_db),
    current: User = Depends(require_roles(*_MANAGER_ROLES)),
):
    """Quản lý/Giám đốc xem đơn nghỉ (mặc định toàn công ty). Chỉ lấy đơn tạo trong mục Nghỉ phép từ T9/2026 trở đi."""
    from sqlalchemy import or_
    q = db.query(LeaveRequest).filter(
        LeaveRequest.company_id == current.company_id,
        LeaveRequest.from_date >= date(2026, 9, 1),
        or_(LeaveRequest.source == "LEAVE", LeaveRequest.source.is_(None)),
        LeaveRequest.source != "SCHEDULE",
    )
    if status:
        q = q.filter(LeaveRequest.status == status)
    return q.order_by(LeaveRequest.status, LeaveRequest.from_date.desc()).all()


@router.get("/schedule", response_model=list[LeaveOut])
def get_schedule_leaves(
    from_date: date | None = None,
    to_date: date | None = None,
    month: str | None = None,  # Định dạng YYYY-MM
    status: LeaveStatus | None = None,
    db: Session = Depends(get_db),
    current: User = Depends(get_current_user),
):
    """Lấy danh sách nghỉ phép / đi muộn toàn công ty cho bảng Lịch làm việc.
    Chỉ lấy các đơn từ tháng 9/2026 trở đi (loại bỏ hoàn toàn dữ liệu test cũ).
    """
    MIN_DATE = date(2026, 9, 1)
    q = db.query(LeaveRequest).filter(
        LeaveRequest.company_id == current.company_id,
        LeaveRequest.from_date >= MIN_DATE,
    )
    if status:
        q = q.filter(LeaveRequest.status == status)
    else:
        # Chỉ hiển thị các đơn ĐÃ ĐƯỢC DUYỆT (APPROVED) lên bảng lịch làm việc
        q = q.filter(LeaveRequest.status == LeaveStatus.APPROVED)

    if month:
        try:
            parts = month.split("-")
            y, m = int(parts[0]), int(parts[1])
            _, last_day = calendar.monthrange(y, m)
            m_start = date(y, m, 1)
            m_end = date(y, m, last_day)
            q = q.filter(LeaveRequest.from_date <= m_end, LeaveRequest.to_date >= m_start)
        except Exception:
            pass
    elif from_date and to_date:
        q = q.filter(LeaveRequest.from_date <= to_date, LeaveRequest.to_date >= from_date)

    return q.order_by(
        LeaveRequest.from_date.asc(),
        func.coalesce(LeaveRequest.decided_at, LeaveRequest.created_at).desc(),
        LeaveRequest.id.desc(),
    ).all()


_ANNOUNCEMENT_LEAVE_TYPES = {"FULL", "MORNING", "AFTERNOON"}
_ANNOUNCEMENT_SCOPES = {"COMPANY", "DEPARTMENTS"}


def _norm_dept(value: str | None) -> str:
    return " ".join((value or "").split()).casefold()


def _split_user_depts(value: str | None) -> set[str]:
    return {_norm_dept(part) for part in (value or "").split(",") if _norm_dept(part)}


def _announcement_visible_to(rec: LeaveAnnouncement, user: User) -> bool:
    if user.role in (UserRole.DIRECTOR, UserRole.ADMIN):
        return True
    if (rec.target_scope or "COMPANY").upper() == "COMPANY":
        return True
    user_depts = _split_user_depts(user.department)
    target_depts = {_norm_dept(d) for d in (rec.departments or []) if _norm_dept(d)}
    return bool(user_depts & target_depts)


@router.get("/announcements", response_model=list[LeaveAnnouncementOut])
def list_leave_announcements(
    db: Session = Depends(get_db),
    current: User = Depends(get_current_user),
):
    """Danh sách thông báo nghỉ phép chung.
    Giám đốc & Admin xem toàn bộ; nhân sự khác xem thông báo cả công ty hoặc thuộc phòng ban của mình.
    """
    rows = (
        db.query(LeaveAnnouncement)
        .filter(LeaveAnnouncement.company_id == current.company_id)
        .order_by(
            LeaveAnnouncement.from_date.desc(),
            LeaveAnnouncement.created_at.desc(),
            LeaveAnnouncement.id.desc(),
        )
        .all()
    )
    return [r for r in rows if _announcement_visible_to(r, current)]


@router.post("/announcements", response_model=LeaveAnnouncementCreatedOut, status_code=201)
def create_leave_announcement(
    payload: LeaveAnnouncementCreate,
    db: Session = Depends(get_db),
    current: User = Depends(require_roles(UserRole.DIRECTOR)),
    zalo: LeaveZaloService = Depends(get_leave_zalo_service),
):
    """Chỉ Giám đốc & Admin được gửi thông báo lịch nghỉ phép chung cho cả công ty hoặc từng phòng ban."""
    title = " ".join((payload.title or "").split())
    if not title:
        raise HTTPException(400, "Vui lòng nhập tiêu đề / lý do nghỉ phép chung.")
    if payload.to_date < payload.from_date:
        raise HTTPException(400, "Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.")

    leave_type = (payload.leave_type or "FULL").upper()
    if leave_type not in _ANNOUNCEMENT_LEAVE_TYPES:
        raise HTTPException(400, "Thời gian nghỉ không hợp lệ.")

    target_scope = (payload.target_scope or "COMPANY").upper()
    if target_scope not in _ANNOUNCEMENT_SCOPES:
        raise HTTPException(400, "Phạm vi áp dụng không hợp lệ.")

    clean_depts: list[str] = []
    if target_scope == "DEPARTMENTS":
        seen: set[str] = set()
        for raw in payload.departments or []:
            cleaned = " ".join((raw or "").split())
            norm = cleaned.casefold()
            if cleaned and norm not in seen:
                seen.add(norm)
                clean_depts.append(cleaned)
        if not clean_depts:
            raise HTTPException(400, "Vui lòng chọn ít nhất một phòng ban.")

    note = payload.note.strip() if payload.note and payload.note.strip() else None
    rec = LeaveAnnouncement(
        company_id=current.company_id,
        created_by_id=current.id,
        title=title,
        from_date=payload.from_date,
        to_date=payload.to_date,
        leave_type=leave_type,
        target_scope=target_scope,
        departments=clean_depts,
        note=note,
    )
    db.add(rec)
    db.commit()
    db.refresh(rec)

    active_users = (
        db.query(User)
        .filter(
            User.company_id == current.company_id,
            User.is_active == True,  # noqa: E712
            User.is_approved == True,  # noqa: E712
            User.id != current.id,
        )
        .order_by(User.id)
        .all()
    )
    if target_scope == "COMPANY":
        recipients = active_users
        scope_label = "Cả công ty"
    else:
        target_set = {_norm_dept(d) for d in clean_depts}
        recipients = [u for u in active_users if _split_user_depts(u.department) & target_set]
        scope_label = ", ".join(clean_depts)

    when_vi = (
        f"{rec.from_date:%d/%m/%Y}"
        if rec.from_date == rec.to_date
        else f"{rec.from_date:%d/%m/%Y} – {rec.to_date:%d/%m/%Y}"
    )
    kind_vi = _LEAVE_TYPE_VI.get(rec.leave_type, "nghỉ cả ngày")
    body_lines = [
        f"Phạm vi: {scope_label}",
        f"Thời gian: {when_vi} ({kind_vi})",
    ]
    if rec.note:
        body_lines.append(f"Ghi chú: {rec.note}")
    sent_count = notify(
        db,
        current.company_id,
        recipients,
        f"Thông báo nghỉ phép chung: {rec.title}",
        "\n".join(body_lines),
        sender_id=current.id,
    )

    log_activity(
        db,
        current,
        "leave.announcement.create",
        "leave_announcement",
        rec.id,
        f"{scope_label}: {rec.title} ({rec.from_date}→{rec.to_date})",
    )
    publish(current.company_id, "leave")

    # Snapshot before OAuth can rollback/expire the ORM session on provider failure.
    saved = LeaveAnnouncementOut.model_validate(rec)
    return LeaveAnnouncementCreatedOut(
        **saved.model_dump(),
        notified_count=sent_count,
        zalo=zalo.send_announcement(saved),
    )


@router.delete("/announcements/{announcement_id}")
def delete_leave_announcement(
    announcement_id: int,
    db: Session = Depends(get_db),
    current: User = Depends(require_roles(UserRole.DIRECTOR)),
):
    """Xóa thông báo nghỉ phép chung (chỉ Giám đốc & Admin)."""
    rec = db.get(LeaveAnnouncement, announcement_id)
    if not rec or rec.company_id != current.company_id:
        raise HTTPException(404, "Không tìm thấy thông báo nghỉ phép chung.")
    info = f"{rec.title} ({rec.from_date}→{rec.to_date})"
    db.delete(rec)
    db.commit()
    log_activity(db, current, "leave.announcement.delete", "leave_announcement", announcement_id, info)
    publish(current.company_id, "leave")
    return {"message": "Đã xóa thông báo nghỉ phép chung."}


@router.get("/{leave_id}", response_model=LeaveOut)
def get_leave(leave_id: int, db: Session = Depends(get_db), current: User = Depends(get_current_user)):
    """Read the exact linked request, independently of list filters, without deciding it."""
    rec = db.get(LeaveRequest, leave_id)
    approver = current.role in (*_MANAGER_ROLES, UserRole.ADMIN)
    if (not rec or rec.company_id != current.company_id
            or (rec.user_id != current.id and not approver)):
        raise HTTPException(404, "Không tìm thấy đơn nghỉ.")
    return rec


@router.post("/{leave_id}/decide", response_model=LeaveOut)
def decide_leave(
    leave_id: int,
    payload: LeaveDecision,
    db: Session = Depends(get_db),
    current: User = Depends(require_roles(*_MANAGER_ROLES)),
    zalo: LeaveZaloService = Depends(get_leave_zalo_service),
):
    rec = db.get(LeaveRequest, leave_id)
    if not rec or rec.company_id != current.company_id:
        raise HTTPException(404, "Không tìm thấy đơn nghỉ.")
    if payload.status not in (LeaveStatus.APPROVED, LeaveStatus.REJECTED):
        raise HTTPException(400, "Trạng thái duyệt không hợp lệ.")
    # Conditional write makes competing/repeated decisions single-use, including
    # requests that read PENDING before a different approver committed.
    result = db.execute(update(LeaveRequest).where(
        LeaveRequest.id == leave_id, LeaveRequest.company_id == current.company_id,
        LeaveRequest.status == LeaveStatus.PENDING,
    ).values(status=payload.status, decided_by_id=current.id, decided_at=vn_now())
        .execution_options(synchronize_session=False))
    if result.rowcount != 1:
        db.rollback()
        raise HTTPException(409, "Đơn đã được xử lý. Vui lòng xem trạng thái mới nhất.")
    db.commit()
    db.refresh(rec)
    log_activity(db, current, f"leave.{payload.status.value.lower()}", "leave_request", rec.id,
                 f"{rec.user_name}: {rec.from_date}→{rec.to_date}")
    _notify_leave_decided(db, rec, current)
    # Trạng thái đơn bên máy người xin đổi ngay; lịch làm việc chung cũng vậy.
    publish(current.company_id, "leave")
    publish(current.company_id, "schedule")
    # Snapshot committed result before OAuth can rollback/expire the ORM session.
    # Only the winning PENDING update reaches this send; failed sends are not retried.
    saved = LeaveOut.model_validate(rec)
    zalo.send_decision(saved)
    return saved


@router.post("/{leave_id}/withdraw", response_model=LeaveOut)
def withdraw_leave(
    leave_id: int,
    db: Session = Depends(get_db),
    current: User = Depends(get_current_user),
):
    """Only the sender may withdraw an undecided leave; keep the original record."""
    rec = db.get(LeaveRequest, leave_id)
    if not rec or rec.company_id != current.company_id or rec.user_id != current.id:
        raise HTTPException(404, "Không tìm thấy đơn nghỉ của bạn.")
    if rec.source not in (None, "LEAVE"):
        raise HTTPException(400, "Chỉ thu hồi đơn được gửi trong mục Nghỉ phép.")
    result = db.execute(update(LeaveRequest).where(
        LeaveRequest.id == leave_id, LeaveRequest.company_id == current.company_id,
        LeaveRequest.user_id == current.id, LeaveRequest.status == LeaveStatus.PENDING,
    ).values(status=LeaveStatus.CANCELED).execution_options(synchronize_session=False))
    if result.rowcount != 1:
        db.rollback()
        raise HTTPException(409, "Đơn đã được xử lý hoặc thu hồi. Vui lòng xem trạng thái mới nhất.")
    db.commit()
    db.refresh(rec)
    log_activity(db, current, "leave.withdraw", "leave_request", rec.id,
                 f"{rec.user_name}: {rec.from_date}→{rec.to_date}")
    publish(current.company_id, "leave")
    publish(current.company_id, "schedule")
    return rec


@router.delete("/{leave_id}")
def delete_leave(
    leave_id: int,
    db: Session = Depends(get_db),
    current: User = Depends(get_current_user),
):
    """Xóa đơn xin nghỉ phép (Dành cho Quản lý/Giám đốc hoặc chính người làm đơn)."""
    rec = db.get(LeaveRequest, leave_id)
    if not rec or rec.company_id != current.company_id:
        raise HTTPException(404, "Không tìm thấy đơn nghỉ.")
    is_admin = current.role in _MANAGER_ROLES or current.role == UserRole.ADMIN
    if not is_admin and rec.user_id != current.id:
        raise HTTPException(403, "Không có quyền xóa đơn nghỉ này.")
    # Lịch tuần sinh viên của tuần đã bắt đầu: chỉ ADMIN mới được xóa.
    if rec.source == "SCHEDULE" and _student_week_locked(rec.from_date, current):
        raise HTTPException(403, _WEEK_LOCKED_MSG)
    # The legacy DELETE must not bypass the owner's pending-only rule or
    # erase the history. Student schedules retain their separate delete flow.
    if rec.user_id == current.id and rec.source in (None, "LEAVE"):
        withdraw_leave(leave_id, db, current)
        return {"message": "Đã thu hồi đơn nghỉ thành công."}
    info = f"{rec.user_name}: {rec.from_date}→{rec.to_date} ({rec.reason})"
    db.delete(rec)
    db.commit()
    log_activity(db, current, "leave.delete", "leave_request", leave_id, info)
    publish(current.company_id, "leave")
    publish(current.company_id, "schedule")
    return {"message": "Đã xóa đơn nghỉ thành công."}


@router.post("/student-week-schedule", response_model=list[LeaveOut])
def save_student_week_schedule(
    payload: StudentWeekSchedulePayload,
    db: Session = Depends(get_db),
    current: User = Depends(get_current_user),
):
    """Đăng ký lịch làm việc theo tuần cho sinh viên (hoặc nhân viên).
    - Sinh viên có thể tự đăng ký lịch cho mình.
    - Quản lý/Giám đốc/Admin có thể đăng ký/chỉnh sửa cho bất kỳ ai trong công ty.
    - Ca làm:
      + ALL_DAY: Đi làm cả ngày (xóa đơn nghỉ nếu có)
      + MORNING_ONLY: Làm sáng - Nghỉ chiều -> leave_type="AFTERNOON"
      + AFTERNOON_ONLY: Làm chiều - Nghỉ sáng -> leave_type="MORNING"
      + OFF: Nghỉ cả ngày -> leave_type="FULL"
    - Tự động duyệt (APPROVED) để hiện ngay lập tức lên bảng Lịch làm việc tổng.
    - Tuần đã bắt đầu (Thứ Hai ≤ hôm nay giờ VN) thì KHÓA: chỉ ADMIN mới được lưu.
    """
    target_user_id = current.id
    is_admin = current.role in _MANAGER_ROLES or current.role == UserRole.ADMIN
    if payload.user_id is not None and payload.user_id != current.id:
        if not is_admin:
            raise HTTPException(403, "Chỉ Quản lý hoặc Giám đốc mới có thể đăng ký lịch cho người khác.")
        target_user = db.get(User, payload.user_id)
        if not target_user or target_user.company_id != current.company_id:
            raise HTTPException(404, "Không tìm thấy nhân sự.")
        target_user_id = target_user.id

    if not payload.days:
        return []

    if any(_student_week_locked(d.date, current) for d in payload.days):
        raise HTTPException(403, _WEEK_LOCKED_MSG)

    dates = [d.date for d in payload.days]
    min_d = min(dates)
    max_d = max(dates)

    # Tìm các đơn nghỉ hiện có của user trong khoảng ngày này (tính theo đơn ngày)
    existing_leaves = (
        db.query(LeaveRequest)
        .filter(
            LeaveRequest.company_id == current.company_id,
            LeaveRequest.user_id == target_user_id,
            LeaveRequest.status != LeaveStatus.CANCELED,
            LeaveRequest.from_date <= max_d,
            LeaveRequest.to_date >= min_d,
        )
        # Serialize schedule edits with approval/withdrawal. A row canceled
        # while this query waits is rechecked and excluded by PostgreSQL.
        .with_for_update()
        .all()
    )
    # Ưu tiên đơn source="SCHEDULE" cho lịch sinh viên nếu ngày đó có nhiều đơn
    existing_map = {}
    for l in existing_leaves:
        if l.from_date == l.to_date:
            if l.from_date not in existing_map or l.source == "SCHEDULE":
                existing_map[l.from_date] = l

    results: list[LeaveRequest] = []

    for item in payload.days:
        curr_leave = existing_map.get(item.date)
        if item.shift == "ALL_DAY":
            # Đi làm cả ngày -> xóa đơn nghỉ nếu có
            if curr_leave:
                db.delete(curr_leave)
        elif item.shift in ("MORNING_ONLY", "AFTERNOON_ONLY", "OFF"):
            # MORNING_ONLY = Làm sáng, nghỉ chiều -> leave_type="AFTERNOON"
            # AFTERNOON_ONLY = Làm chiều, nghỉ sáng -> leave_type="MORNING"
            # OFF = Nghỉ cả ngày -> leave_type="FULL"
            l_type = (
                "AFTERNOON"
                if item.shift == "MORNING_ONLY"
                else ("MORNING" if item.shift == "AFTERNOON_ONLY" else "FULL")
            )
            default_reason = (
                "Đi học (Nghỉ chiều)"
                if l_type == "AFTERNOON"
                else ("Đi học (Nghỉ sáng)" if l_type == "MORNING" else "Đi học (Nghỉ cả ngày)")
            )
            reason = item.reason.strip() if item.reason and item.reason.strip() else default_reason

            if curr_leave:
                curr_leave.leave_type = l_type
                curr_leave.reason = reason
                curr_leave.status = LeaveStatus.APPROVED
                curr_leave.source = "SCHEDULE"
                curr_leave.decided_by_id = current.id
                curr_leave.decided_at = vn_now()
                results.append(curr_leave)
            else:
                new_leave = LeaveRequest(
                    company_id=current.company_id,
                    user_id=target_user_id,
                    from_date=item.date,
                    to_date=item.date,
                    leave_type=l_type,
                    reason=reason,
                    status=LeaveStatus.APPROVED,
                    source="SCHEDULE",
                    decided_by_id=current.id,
                    decided_at=vn_now(),
                )
                db.add(new_leave)
                results.append(new_leave)

    db.commit()
    for r in results:
        db.refresh(r)

    log_activity(
        db,
        current,
        "leave.student_schedule",
        "user",
        target_user_id,
        f"Đăng ký lịch sinh viên tuần ({min_d} - {max_d}): {len(results)} ngày nghỉ/nửa ngày",
    )
    return results
