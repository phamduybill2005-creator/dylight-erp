// Kiểu dữ liệu phản chiếu schema của backend (giữ đồng bộ với app/schemas.py).

export type Role = "ADMIN" | "DIRECTOR" | "MANAGER" | "MANAGER_MID" | "FIELD_STAFF";

export interface User {
  id: number;
  company_id: number;
  email: string;
  full_name: string;
  role: Role;
  is_active: boolean;
  is_approved: boolean;
  phone?: string | null;
  address?: string | null;
  dob?: string | null;
  identity_card?: string | null;
  cv_details?: string | null;
  schedule?: string | null;
  department?: string | null;
  manager_id?: number | null;
  manager_ids?: string | null;
  manager_name?: string | null;
  yunatt_code?: string | null;   // mã nhân viên trên máy chấm công Yunatt
  work_start?: string | null;    // giờ làm cơ sở "HH:MM" (đánh giá đi muộn)
  work_end?: string | null;      // giờ ra cơ sở "HH:MM"
  has_subordinates?: boolean;    // BE tính: người này có ≥1 cấp dưới trực tiếp
  // BE tính, CHỈ có ở /auth/me: được sửa giờ của mọi người trên mọi đầu việc hay
  // không (Giám đốc / Quản trị hệ thống / Quản lý cấp cao = true).
  can_edit_all_hours?: boolean;
  // BE tính, CHỈ có ở /auth/me: được XÓA VĨNH VIỄN dữ liệu trong Thùng rác.
  can_purge_archive?: boolean;
}

export interface Company {
  id: number;
  name: string;
  code: string;
  tax_code?: string | null;
  is_active: boolean;
}

export interface KpiSummary {
  active_contracts: number;
  total_contract_value: number;
  total_invoice_cost: number;
  total_collected: number;
  estimated_profit: number;
  pending_invoices: number;
}

export interface ProjectProfit {
  project_id: number;
  project_name: string;
  contract_value: number;
  cost: number;
  profit: number;
  margin_percent: number;
}

export type ProjectStatus =
  | "PLANNING" | "IN_PROGRESS" | "ON_HOLD" | "COMPLETED" | "CLOSED";

export interface Project {
  id: number;
  company_id: number;
  bid_id?: number | null;
  code: string;                       // 管理番号 (mã quản lý)
  name: string;                       // プロジェクト名
  group_name?: string | null;         // グループ (nhóm)
  geo_manager?: string | null;        // GEO担当 (tên, text)
  dosco_manager?: string | null;      // DOSCO担当 (tên, text)
  location?: string | null;
  manager_name?: string | null;
  lead_id?: number | null;
  lead_name?: string | null;
  lead_department?: string | null;
  status: ProjectStatus;
  status_locked?: boolean;   // true = trạng thái do lãnh đạo ÉP, không tính tự động
  start_date?: string | null;
  end_date?: string | null;
  internal_deadline?: string | null;
  evaluation?: string | null;
  created_at: string;
  members?: User[];
  progress_percent?: number; // % tiến độ THỰC (trung bình các mốc), do BE tính
  total_hours?: number;      // tổng số giờ làm (tính từ timesheets)
  total_days?: number;       // tổng số ngày làm (total_hours / 8)
  manual_hours?: number | string | null;  // MANUAL TIME — số giờ NHẬP TAY
  revenue?: number | string | null;       // DOANH THU nhập tay (giữ lại, không còn dùng)
  client_hours?: number | string | null;  // TIME KHÁCH HÀNG (giờ tính tiền với khách)
  unit_price?: number | string | null;    // ĐƠN GIÁ (VND/giờ) — doanh thu = giờ × đơn giá
  is_deleted?: boolean;
  deleted_at?: string | null;
  deleted_by_id?: number | null;
}

export interface DeletedProject {
  id: number;
  code: string;
  name: string;
  group_name?: string | null;
  geo_manager?: string | null;
  dosco_manager?: string | null;
  deleted_at?: string | null;
  deleted_by_name?: string | null;
}

export interface DeletedItem {
  id: number;
  project_id: number;
  project_code?: string | null;
  project_name?: string | null;
  code?: string | null;
  name: string;
  department?: string | null;
  unit?: string | null;
  parent_id?: number | null;
  deleted_at?: string | null;
  deleted_by_name?: string | null;
}

export type InvoiceStatus =
  | "PENDING" | "PROCESSING" | "EXTRACTED" | "VERIFIED" | "REJECTED";

export interface Invoice {
  id: number;
  company_id: number;
  project_id?: number | null;
  contract_id?: number | null;
  image_url?: string | null;
  original_filename?: string | null;
  supplier_name?: string | null;
  supplier_tax_code?: string | null;
  invoice_number?: string | null;
  invoice_date?: string | null;
  amount_no_vat: number;
  vat_amount: number;
  total_amount: number;
  category?: string | null;
  ocr_confidence?: number | null;
  status: InvoiceStatus;
  created_at: string;
}

export type BidStatus = "DRAFT" | "SUBMITTED" | "WON" | "LOST" | "CANCELLED";

export interface Bid {
  id: number;
  company_id: number;
  code: string;
  name: string;
  investor?: string | null;
  package_value: number | null;   // null khi bị ẩn (chỉ Giám đốc thấy giá gói thầu)
  status: BidStatus;
  submit_date?: string | null;
  result_date?: string | null;
  note?: string | null;
  created_at: string;
}

export type ContractStatus = "DRAFT" | "ACTIVE" | "COMPLETED" | "LIQUIDATED";

export interface Contract {
  id: number;
  company_id: number;
  project_id: number;
  code: string;
  name: string;
  partner?: string | null;
  value_no_vat: number;
  vat_percent: number;
  status: ContractStatus;
  sign_date?: string | null;
  created_at: string;
}

export type PaymentType = "ADVANCE" | "PROGRESS" | "FINAL";
export type PaymentDirection = "IN" | "OUT";

export interface Payment {
  id: number;
  company_id: number;
  contract_id: number;
  code?: string | null;
  payment_type: PaymentType;
  direction: PaymentDirection;
  amount: number;
  payment_date?: string | null;
  note?: string | null;
  created_at: string;
}

export interface Progress {
  id: number;
  company_id: number;
  project_id: number;
  title: string;
  percent_complete: number;
  planned_date?: string | null;
  actual_date?: string | null;
  note?: string | null;
  assignee_id?: number | null;      // người thực hiện
  assignee_name?: string | null;
  quantity?: number;                // khối lượng
  status?: string;                  // TODO / DOING / DONE
  created_at: string;
}

// Chấm công (attendance) — 1 bản ghi / người / ngày.
export type AttendanceSource = "MANUAL" | "MACHINE" | "API";

export type AttendanceSession = "AM" | "PM";
export type ReconciliationStatus = "PRESENT" | "EXCUSED_ABSENCE" | "UNEXCUSED_ABSENCE" | "EXCUSED_LATE" | "UNEXCUSED_LATE" | "PENDING_APPROVAL" | "NEEDS_REVIEW" | "WAITING_DATA" | "NOT_SCHEDULED" | "NOT_FINISHED";
export type AttendancePermissionDecision = "EXCUSED_LATE" | "EXCUSED_ABSENCE" | "EXCUSED_EARLY" | "EXCUSED_LATE_EARLY";
export interface AttendancePermissionOverride {
  decision: AttendancePermissionDecision;
  reason: string;
  approved_by: string;
  recorded_by: string;
  updated_at: string;
}
export interface AttendanceSessionResult {
  session: AttendanceSession;
  status: ReconciliationStatus;
  late_minutes: number;
  early_status?: "EXCUSED_EARLY" | "UNEXCUSED_EARLY" | null;
  early_minutes?: number;
  explanation: string;
  leave_id: number | null;
  permission_source: "LEAVE" | "ADMIN" | null;
  override: AttendancePermissionOverride | null;
  data_confirmed: boolean;
}
export interface AttendanceReconciliationRow {
  user_id: number;
  full_name: string;
  department: string | null;
  work_date: string;
  attendance_id: number | null;
  check_in: string | null;
  check_out: string | null;
  morning: AttendanceSessionResult;
  afternoon: AttendanceSessionResult;
  needs_attention: boolean;
  can_edit_permission?: boolean;
  forgot_punches?: AttendanceForgotPunch[];
}
export interface AttendanceForgotPunch {
  punch: "IN" | "OUT";
  decision: "FORGOT";
  reported_at: string | null;
  reason: string;
  approved_by: string;
  recorded_by: string;
  updated_at: string;
}
export interface AttendanceForgotPunchPayload {
  user_id: number;
  work_date: string;
  punch: "IN" | "OUT";
  decision: "FORGOT" | null;
  reported_at: string | null;
  reason: string;
  approved_by: string;
}
export interface AttendanceDataConfirmation {
  work_date: string;
  session: AttendanceSession;
  confirmed_by: string;
  confirmed_at: string;
  reason: string;
}
export interface AttendanceReconciliation {
  rows: AttendanceReconciliationRow[];
  confirmations: AttendanceDataConfirmation[];
  confirmation_available: Record<AttendanceSession, boolean>;
}
export interface AttendancePermissionPayload {
  user_id: number;
  work_date: string;
  session: AttendanceSession;
  decision: AttendancePermissionDecision | null;
  reason: string;
  approved_by: string;
}
export interface AttendanceDayPermissionPayload extends Omit<AttendancePermissionPayload, "session"> {
  sessions: AttendanceSession[];
}

export interface Attendance {
  id: number;
  company_id: number;
  user_id: number;
  work_date: string;          // "YYYY-MM-DD"
  check_in?: string | null;   // ISO datetime
  check_out?: string | null;  // ISO datetime
  source: AttendanceSource;
  device_id?: string | null;
  note?: string | null;
  worked_minutes: number;
  is_late: boolean;
  is_late_override?: boolean | null;
  work_credit?: number;       // CÔNG theo ca của ngày: cả 2 ca = 1, một ca = 0.5 (backend tính)
  created_at: string;
  user_name?: string | null;
}

export interface AttendanceSummary {
  user_id: number;
  full_name: string;
  present_days: number;
  late_days: number;
  total_hours: number;
}

// Đồng bộ tự động từ Yunatt (máy chấm công cloud).
export interface YunattUnmatched {
  staff_number: string;
  staff_name?: string | null;
}
export interface YunattSyncResult {
  months: string[];
  rows: number;
  matched: number;
  days_updated: number;
  days_no_checkout: number;
  unmatched: YunattUnmatched[];
}
export interface YunattPerson {
  staff_number: string;
  staff_name?: string | null;
  user_id?: number | null;     // nhân viên ERP đã map (nếu có)
  user_name?: string | null;
}
// Trạng thái lần đồng bộ Yunatt gần nhất (theo dõi job tự động 20:00).
export interface YunattSyncStatus {
  ran_at: string;              // ISO datetime
  ok: boolean;
  trigger: "auto" | "manual";
  months?: string | null;
  rows: number;
  matched: number;
  days_updated: number;
  days_no_checkout: number;
  unmatched_count: number;
  message?: string | null;     // nội dung lỗi nếu ok=false
}

// Đánh giá 2 chiều nhân viên <-> quản lý trực tiếp.
export type EvaluationDirection = "STAFF_TO_MANAGER" | "MANAGER_TO_STAFF";

export interface Evaluation {
  id: number;
  company_id: number;
  period: string;             // tuần = ngày Thứ 7 "YYYY-MM-DD" (tự suy từ eval_date)
  eval_date?: string | null;  // ngày chấm "YYYY-MM-DD"
  project_id?: number | null; // dự án (tùy chọn)
  project_name?: string | null;
  evaluator_id: number;
  evaluatee_id: number;
  direction: EvaluationDirection;
  rating: number;             // 1-5
  comment?: string | null;
  created_at: string;
  evaluator_name?: string | null;
  evaluatee_name?: string | null;
}

// Đánh giá CHÉO 360° theo DỰ ÁN — các thành viên chấm lẫn nhau (1 phiếu/người/dự án).
export interface ProjectEvaluation {
  id: number;
  project_id: number;
  evaluator_id: number;         // = 0 khi phiếu "về mình" đã ẩn danh người chấm
  evaluatee_id: number;
  rating: number;               // 1-5
  comment?: string | null;
  created_at: string;
  evaluator_name?: string | null;
  evaluatee_name?: string | null;
}

export interface ProjectEvalParticipant {
  user_id: number;
  full_name: string;
  role: Role;
  department?: string | null;
  is_lead: boolean;
}

export interface ProjectEvalSummaryRow {
  user_id: number;
  full_name: string;
  avg_rating: number;
  num_ratings: number;
}

export interface ProjectEvaluationView {
  project_id: number;
  can_manage: boolean;                     // chủ trì/Giám đốc -> thấy tổng hợp cả nhóm
  participants: ProjectEvalParticipant[];
  given: ProjectEvaluation[];              // phiếu MÌNH đã chấm (prefill form)
  received: ProjectEvaluation[];           // phiếu VỀ MÌNH (đã ẩn danh người chấm)
  my_avg?: number | null;
  my_count: number;
  summary: ProjectEvalSummaryRow[];        // chỉ khi can_manage
  all_evaluations: ProjectEvaluation[];    // chỉ khi can_manage — từng phiếu, có tên
}

// Đối tác (Partner) — Chủ đầu tư / Nhà cung cấp / Nhà thầu phụ.
export type PartnerType = "INVESTOR" | "SUPPLIER" | "SUBCONTRACTOR";

export interface Partner {
  id: number;
  company_id: number;
  type: PartnerType;
  name: string;
  tax_code?: string | null;
  contact_person?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  note?: string | null;
  is_active: boolean;
  created_at: string;
}

// Timesheet — giờ làm thực tế mỗi người khai cho từng dự án theo ngày.
export interface Timesheet {
  id: number;
  user_id: number;
  project_id: number;
  project_item_id?: number | null;   // đầu việc (hạng mục) gắn giờ; null = cấp dự án
  work_date: string;         // "YYYY-MM-DD"
  hours: number;
  note?: string | null;
  user_name?: string | null;
  project_name?: string | null;
  project_code?: string | null;
}

// Phòng ban (danh mục do Admin/Giám đốc quản lý).
export interface Department {
  id: number;
  name: string;
  order_index: number;
}

// Bảng lương (Payroll).
export type SalaryType = "MONTHLY" | "DAILY";

export interface SalaryConfig {
  id: number;            // = user id
  full_name: string;
  base_salary: number;
  salary_type: SalaryType;
  allowance: number;
  num_dependents: number;
}

export interface Payroll {
  id: number;
  company_id: number;
  user_id: number;
  period: string;        // "YYYY-MM"
  working_days: number;
  base_amount: number;
  allowance: number;
  gross: number;
  insurance: number;
  personal_income_tax: number;
  net: number;
  note?: string | null;
  created_at: string;
  user_name?: string | null;
}

// Nghỉ phép
export type LeaveStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELED";
export type LeaveType = "FULL" | "MORNING" | "AFTERNOON" | "LATE" | "LATE_MORNING" | "LATE_AFTERNOON";
export interface LeaveRequest {
  id: number; company_id: number; user_id: number;
  from_date: string; to_date: string; leave_type?: string | null; reason?: string | null;
  allowed_arrival_time?: string | null;
  status: LeaveStatus; source?: string | null;
  decided_by_id?: number | null; decided_by_name?: string | null; decided_at?: string | null;
  created_at: string; user_name?: string | null; days: number;
}

export type StudentShift = "ALL_DAY" | "MORNING_ONLY" | "AFTERNOON_ONLY" | "OFF";

export interface StudentDaySchedule {
  date: string;       // "YYYY-MM-DD"
  shift: StudentShift;
  reason?: string | null;
}

export interface StudentWeekSchedulePayload {
  user_id?: number | null;
  days: StudentDaySchedule[];
}

export type LeaveAnnouncementScope = "COMPANY" | "DEPARTMENTS";

export interface LeaveAnnouncement {
  id: number;
  company_id: number;
  created_by_id: number;
  created_by_name?: string | null;
  title: string;
  from_date: string;
  to_date: string;
  leave_type: string;
  target_scope: LeaveAnnouncementScope;
  departments: string[];
  note?: string | null;
  days: number;
  created_at: string;
}

export interface LeaveAnnouncementCreatePayload {
  title: string;
  from_date: string;
  to_date: string;
  leave_type: "FULL" | "MORNING" | "AFTERNOON";
  target_scope: LeaveAnnouncementScope;
  departments: string[];
  note?: string | null;
}

// Thiết bị
export interface Equipment {
  id: number; company_id: number; code?: string | null; name: string;
  status: string; note?: string | null; created_at: string;
}
export interface EquipmentLog {
  id: number; company_id: number; equipment_id: number; project_id?: number | null;
  log_date?: string | null; hours_used: number; fuel: number; note?: string | null;
  created_at: string; equipment_name?: string | null; project_name?: string | null;
}

// Nhật ký hoạt động (audit)
export interface ActivityLog {
  id: number; company_id: number; user_id?: number | null; action: string;
  entity_type?: string | null; entity_id?: number | null; detail?: string | null;
  created_at: string; user_name?: string | null;
  action_label?: string | null;   // BE dịch sẵn sang tiếng Việt (app/audit.py)
  entity_label?: string | null;
}

// Tài chính
export interface FinanceSummary {
  total_in: number; total_out: number; balance: number;
  total_contract_value: number; total_cost: number;
}
export interface DebtRow {
  contract_id: number; contract_code: string; project_name?: string | null;
  partner?: string | null; contract_value: number; collected: number;
  remaining: number; collect_percent: number;
}

// Hồ sơ thiết kế (đặc thù cty thiết kế cầu đường)
export type DesignPhase = "SURVEY" | "BASIC" | "TECHNICAL" | "SHOP";
export type DesignDocStatus = "DRAFT" | "SUBMITTED" | "REVIEWING" | "APPROVED" | "REVISE";
export interface DesignDocument {
  id: number; company_id: number; project_id: number;
  phase: DesignPhase; code?: string | null; name: string;
  discipline?: string | null; version?: string | null; status: DesignDocStatus;
  file_url?: string | null; note?: string | null;
  created_at: string; project_name?: string | null; created_by_name?: string | null;
}

// Hạng mục dự toán (BOQ) — mô hình 2 cấp: nhóm cha (parent_id=null) + đầu việc con.
export interface ProjectItem {
  id: number;
  company_id: number;
  project_id: number;
  parent_id: number | null;
  order_index: number;
  code?: string | null;
  name: string;
  unit?: string | null;
  quantity: number;
  unit_price: number;
  amount: number;          // thành tiền = khối lượng × đơn giá (đầu việc con)
  progress: number;        // % hoàn thành đầu việc (0..100) — dùng tính tiến độ dự án
  department?: string | null;  // phòng ban phụ trách (gán ở cấp nhóm cha)
  assignee_id?: number | null;   // người được giao đầu việc (giao việc cho ai)
  assignee_name?: string | null; // tên người được giao (hiển thị)
  worker_ids?: number[];       // người cùng thực hiện, vẫn giữ khi chưa có giờ công
  rating?: number;         // đánh giá hạng mục: 0 = chưa chấm, 1..5 sao
  note?: string | null;
  due_date?: string | null;    // hạn nộp (YYYY-MM-DD) từng hạng mục/đầu việc
  done_date?: string | null;   // ngày đánh dấu hoàn thành (so due_date -> đúng/trễ hạn)
  created_at: string;
}

export interface ProjectItemRating {
  id: number;
  project_item_id: number;
  user_id: number;
  rating: number;
}


// Tiến độ theo ngày — 1 điểm = (ngày, phòng ban, %). department "" = toàn dự án.
export interface ProgressPoint {
  date: string;        // "YYYY-MM-DD"
  department: string;  // "" = toàn dự án
  percent: number;
}
export interface ProgressHistory {
  project_id: number;
  snapshots: ProgressPoint[];
}

// Thông báo nội bộ
export interface Notification {
  id: number;
  sender_id?: number | null;
  sender_name?: string | null;
  title: string;
  body?: string | null;
  is_read: boolean;
  created_at: string;
}

// Giao việc / phân công
export interface Assignment {
  id: number;
  company_id: number;
  assigner_id: number;
  assigner_name?: string | null;
  assignee_id: number;
  assignee_name?: string | null;
  project_id?: number | null;
  project_name?: string | null;
  title: string;
  description?: string | null;
  status: string;
  started_at?: string | null;   // BE tự đóng dấu khi bắt đầu làm
  done_at?: string | null;      // BE tự đóng dấu khi hoàn thành
  created_at: string;
}

// Đồng nghiệp (danh bạ) + biệt danh riêng tư của mình
export interface Colleague {
  id: number;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  role: Role;
  department?: string | null;
  manager_id?: number | null;
  manager_ids?: string | null;
  manager_name?: string | null;
  my_nickname?: string | null;
  in_my_team: boolean;
  has_subordinates?: boolean;    // BE tính: người này có ≥1 cấp dưới trực tiếp
}

// Tổng hợp điểm đánh giá 1 người nhận trong kỳ (cho Giám đốc)
export interface EvaluationSummary {
  user_id: number;
  full_name: string;
  role: Role;
  avg_rating: number;
  num_ratings: number;
}

/** 1 dòng bảng Đánh giá của Giám đốc trong 1 tháng. */
export interface EvaluationOverviewRow {
  user_id: number;
  full_name: string;
  role: Role;
  department?: string | null;
  office_hours: number;         // giờ có mặt theo chấm công (đã trừ nghỉ trưa)
  project_hours: number;        // giờ khai ở bảng tiến độ dự án
  late_days: number;            // số ngày đi muộn (đơn đi muộn đã duyệt không tính)
  my_rating?: number | null;    // sao mình đã chấm trong tháng; null = chưa chấm
}

// Đánh giá theo người/tháng: chấm công/Ý thức từ đối soát, CL/HN do Giám đốc nhập.
// Đánh giá ĐỒNG NGHIỆP theo tháng (tab "Đánh giá" — mọi người trừ Giám đốc):
// QUALITY = "Chất lượng công việc", TEAM = "Hòa đồng, tập thể"; scores = 3 tiêu chí, mỗi tiêu chí 1–5.
export type PeerReviewKind = "QUALITY" | "TEAM";
export interface PeerReview {
  id: number;
  evaluatee_id: number;
  evaluatee_name?: string | null;
  month: string;              // "YYYY-MM"
  kind: PeerReviewKind;
  scores: number[];
  updated_at?: string | null;
}
// Tổng hợp cho Giám đốc / Quản trị: TB 1–5 + số phiếu 1 người nhận theo tháng & loại.
export interface PeerReviewSummaryRow {
  user_id: number;
  month: string;
  kind: PeerReviewKind;
  avg: number;
  count: number;
}

// Chi tiết chỉ dành cho Giám đốc / Quản trị, tải khi mở số phiếu trong bảng tổng hợp.
export interface PeerReviewDetails {
  evaluatee_id: number;
  evaluatee_name: string;
  kind: PeerReviewKind;
  from_month: string;
  to_month: string;
  count: number;
  evaluators: {
    evaluator_id: number;
    evaluator_name: string;
    avg: number;
    count: number;
    reviews: { id: number; month: string; scores: [number, number, number]; avg: number; updated_at: string | null }[];
  }[];
}

export interface EvaluationMonthReview {
  user_id: number;
  month: string;
  late_cp: number;                 // lần đi muộn có phép
  late_kp: number;                 // lần đi muộn không phép
  leave_cp: number;                // ngày nghỉ có phép (0,5 ngày/buổi)
  leave_kp: number;                // ngày nghỉ không phép (0,5 ngày/buổi)
  attendance_pending_sessions: number; // buổi chưa đủ kết luận, không tính vi phạm
  attitude_points?: number | null; // Ý thức tự tính, tối đa 5
  score_attitude?: number | null;  // Ý thức tự tính quy đổi (%), tối đa 25
  score_quality?: number | null;   // lịch sử: Giám đốc nhập tay (%); giao diện không dùng nữa
  score_team?: number | null;      // lịch sử: Giám đốc nhập tay (%); giao diện không dùng nữa
  leave_cp_auto: number;           // alias tương thích của leave_cp
  peer_quality?: number | null;    // Chất lượng công việc: TB /5 đồng nghiệp chấm; null = chưa ai chấm
  peer_quality_count: number;      // số phiếu Chất lượng công việc
  peer_team?: number | null;       // Hòa đồng, tập thể: TB /5 đồng nghiệp chấm
  peer_team_count: number;         // số phiếu Hòa đồng, tập thể
}


// Chat nội bộ — hội thoại 1-1 (DIRECT) và nhóm tự tạo (GROUP).
export type ConversationType = "DIRECT" | "GROUP";

export interface ChatMember {
  user_id: number;
  user_name?: string | null;
}

export interface Conversation {
  id: number;
  type: ConversationType;
  title?: string | null;          // DIRECT: FE hiển thị tên người kia
  project_id?: number | null;     // != null => nhóm chat gắn dự án
  members: ChatMember[];
  last_message?: string | null;   // preview tin cuối
  last_message_at?: string | null;
  unread: number;                 // số tin chưa đọc của mình
  created_at: string;
}

export interface ReactionAgg {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface ChatMessage {
  id: number;
  conversation_id: number;
  sender_id: number;
  sender_name?: string | null;
  body: string;
  created_at: string;
  reactions?: ReactionAgg[];
}

// Phòng ban (danh mục) — quản trị viên / giám đốc tạo, mọi người xem.
export interface Department {
  id: number;
  name: string;
  order_index: number;
}

/** Một ô nhân sự trong SƠ ĐỒ TỔ CHỨC (khớp OrgChartNode ở backend). */
export interface OrgChartNode {
  key: string;
  name: string;
  deptLabel: string;
  jpDeptLabel: string;
  bgClass: string;
  textClass: string;
  borderColor: string;
}

/** Các CỤM ô theo đúng bố cục đang vẽ (nhánh trái = 3D, nhánh phải = Cầu đường). */
export interface OrgChartData {
  level1: OrgChartNode[];
  level2: OrgChartNode[];
  level3: OrgChartNode[];
  level4Left: OrgChartNode[];
  level4Right: OrgChartNode[];
  level5Left: OrgChartNode[];
  level5Right: OrgChartNode[];
  level6Left: OrgChartNode[];
  level6Right: OrgChartNode[];
}

export interface OrgChartOut {
  data: OrgChartData;
  updated_at?: string | null;
  updated_by_name?: string | null;
  can_edit: boolean;
}
