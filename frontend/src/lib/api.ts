// Lớp gọi API tới backend FastAPI. Tự gắn JWT vào header Authorization.
// Lưu ý: MVP lưu token trong localStorage cho đơn giản. Production nên dùng
// cookie httpOnly + NextAuth để an toàn hơn trước tấn công XSS.
import type { NotificationSendResult } from "./notification-send-result";
import { leaveLoginPath } from "./leave-links";
import type { AttendanceReconciliation, AttendanceReconciliationRow, AttendancePermissionPayload, AttendanceDayPermissionPayload, AttendanceForgotPunchPayload, AttendanceDataConfirmation, AttendanceSession } from "./types";

import type { Role, Company, Invoice, KpiSummary, Project, ProjectProfit, User, Bid, Contract, Payment, Progress, ProjectItem, ProjectItemRating, Attendance, AttendanceSummary, Evaluation, Partner, SalaryConfig, Payroll, LeaveRequest, LeaveAnnouncement, LeaveAnnouncementCreatePayload, StudentWeekSchedulePayload, Equipment, EquipmentLog, ActivityLog, FinanceSummary, DebtRow, DesignDocument, Notification, Assignment, Colleague, EvaluationSummary, EvaluationOverviewRow, EvaluationMonthReview, PeerReview, PeerReviewKind, PeerReviewSummaryRow, PeerReviewDetails, YunattSyncResult, YunattPerson, YunattSyncStatus, Conversation, ChatMessage, ProgressHistory, ProjectEvaluation, ProjectEvaluationView, Department, Timesheet, DeletedProject, DeletedItem, OrgChartData, OrgChartOut } from "./types";
import type { ProjectGroupHours } from "./bando-hours";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE || "http://localhost:8000/api/v1";

// Gốc phục vụ file tĩnh (ảnh hóa đơn) từ backend. Production trỏ về domain ERP.
export const ASSET_BASE =
  process.env.NEXT_PUBLIC_ASSET_BASE || "http://localhost:8000";

const TOKEN_KEY = "dylight_token";

// Cache người dùng hiện tại (/me) trong bộ nhớ để KHÔNG phải chờ mạng mỗi lần
// chuyển trang -> hết "giật màn hình trắng". Chỉ tồn tại trong phiên SPA; reset khi đăng xuất.
let cachedMe: User | null = null;
// Tài khoản THẬT (chưa đổi vai trò) — menu tài khoản cần để hiện đúng người & gate chế độ xem.
let realMe: User | null = null;

// ---- XEM GIAO DIỆN VỚI VAI TRÒ KHÁC (chỉ Giám đốc / Quản trị hệ thống) ----
// Chỉ đổi vai trò ở PHÍA GIAO DIỆN: mọi trang đọc api.me()/cachedUser() nên tự đổi
// menu, cột, nút theo vai trò được chọn. Token vẫn là tài khoản thật -> máy chủ vẫn
// trả dữ liệu theo quyền thật, và mọi thao tác ghi vẫn ghi bằng tài khoản thật.
// Lưu trong sessionStorage: đóng trình duyệt / đăng xuất là hết (tokenStore.clear xoá).
const PREVIEW_ROLE_KEY = "dylight_preview_role";
const PREVIEW_ALLOWED: Role[] = ["ADMIN", "DIRECTOR"];
const ROLE_VALUES: Role[] = ["ADMIN", "DIRECTOR", "MANAGER", "MANAGER_MID", "FIELD_STAFF"];

export const previewRole = {
  get(): Role | null {
    try {
      const r = sessionStorage.getItem(PREVIEW_ROLE_KEY) as Role | null;
      if (r && ROLE_VALUES.includes(r)) return r;
      if (r !== null) sessionStorage.removeItem(PREVIEW_ROLE_KEY);
      return null;
    } catch {
      return null;
    }
  },
  set(r: Role | null) {
    try {
      if (r && ROLE_VALUES.includes(r)) sessionStorage.setItem(PREVIEW_ROLE_KEY, r);
      else sessionStorage.removeItem(PREVIEW_ROLE_KEY);
    } catch {}
  },
  /** Tài khoản này có được dùng chế độ xem không (tính theo vai trò THẬT). */
  allowed: (u: User | null | undefined) => !!u && PREVIEW_ALLOWED.includes(u.role),
};

/** Trả về bản sao người dùng với vai trò đang xem; không đủ quyền thì xoá lựa chọn và giữ nguyên. */
function applyPreviewRole(u: User): User {
  const r = previewRole.get();
  if (!r) return u;
  if (!previewRole.allowed(u)) { previewRole.set(null); return u; }
  if (r === u.role) return u;
  // Quản lý cấp cao = quản lý KHÔNG có cấp trên; cấp trung / nhân viên giữ quản lý thật.
  return {
    ...u,
    role: r,
    manager_id: r === "MANAGER" ? null : u.manager_id,
    manager_ids: r === "MANAGER" ? null : u.manager_ids,
    manager_name: r === "MANAGER" ? null : u.manager_name,
    has_subordinates: r === "MANAGER" || r === "MANAGER_MID",
    // Xem thử bằng vai trò khác thì bảng giờ và nút xóa vĩnh viễn cũng phải
    // khóa/mở theo vai trò đó — đúng 3 cấp ở deps.is_top_leadership.
    can_edit_all_hours: r === "ADMIN" || r === "DIRECTOR" || r === "MANAGER",
    can_purge_archive: r === "ADMIN" || r === "DIRECTOR" || r === "MANAGER",
  };
}

export const tokenStore = {
  get: () => (typeof window !== "undefined" ? localStorage.getItem(TOKEN_KEY) : null),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => {
    cachedMe = null;
    realMe = null;
    localStorage.removeItem(TOKEN_KEY);
    // Đăng xuất -> quên luôn ID và mọi lựa chọn đã nhớ của phiên này.
    try {
      localStorage.removeItem("dylight_uid");
      sessionStorage.clear();
    } catch {}
  },
};

/** Hàm fetch lõi: chèn token, parse JSON, ném lỗi có thông điệp tiếng Việt. */
async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = tokenStore.get();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (!(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch (err) {
    console.error(`API Fetch Error [${path}]:`, err);
    throw new Error("Không thể kết nối đến máy chủ (Render đang cập nhật/khởi động lại). Vui lòng thử lại sau vài giây!");
  }

  if (res.status === 401) {
    cachedMe = null;
    tokenStore.clear();
    if (typeof window !== "undefined") window.location.href = leaveLoginPath(window.location.pathname, window.location.search);
    throw new Error("Phiên đăng nhập đã hết hạn.");
  }
  if (!res.ok) {
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.detail || `Lỗi máy chủ (${res.status}).`);
  }
  // Refresh mounted reconciliation after local punch/leave changes as well as SSE/polling.
  if (init.method && !["GET", "HEAD"].includes(init.method.toUpperCase()) && /^\/(attendance|leave)(\/|$)/.test(path)
    && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event("attendance-reconciliation-changed"));
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  // --- Auth ---
  async login(email: string, password: string): Promise<string> {
    // Backend dùng OAuth2 password form: trường 'username' = email.
    const form = new URLSearchParams({ username: email, password });
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
    if (!res.ok) throw new Error("Email hoặc mật khẩu không đúng.");
    const data = await res.json();
    tokenStore.set(data.access_token);
    return data.access_token;
  },
  async loginWithGoogle(credential: string): Promise<string> {
    // Gửi ID token của Google cho backend xác minh & cấp JWT của hệ thống.
    const res = await fetch(`${API_BASE}/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => null);
      throw new Error(detail?.detail || "Đăng nhập Google thất bại.");
    }
    const data = await res.json();
    tokenStore.set(data.access_token);
    return data.access_token;
  },
  // Lấy người dùng hiện tại + LƯU CACHE. Trang gọi lại khi chuyển trang nhưng
  // dùng cachedUser() để render ngay -> không nháy trắng trong lúc chờ mạng.
  me: async () => {
    const u = await request<User>("/auth/me");
    realMe = u;
    cachedMe = applyPreviewRole(u);   // đang "xem với vai trò khác" -> mọi trang thấy vai trò đó
    // Ghi lại ID để useStickyState tách lựa chọn theo TỪNG NGƯỜI (hai người dùng
    // chung máy không thừa hưởng bộ lọc của nhau).
    try { localStorage.setItem("dylight_uid", String(u.id)); } catch {}
    return cachedMe;
  },
  /** Người dùng đã nạp gần nhất (đồng bộ, không gọi mạng) — dùng làm state khởi tạo. */
  cachedUser: (): User | null => cachedMe,
  /** Tài khoản THẬT đã nạp gần nhất (không đổi vai trò) — cho menu tài khoản / thanh báo chế độ xem. */
  realUser: (): User | null => realMe,

  // --- Dữ liệu ---
  companies: () => request<Company[]>("/companies"),
  projects: () => request<Project[]>("/projects"),
  kpiSummary: () => request<KpiSummary>("/dashboard/summary"),
  profitByProject: () => request<ProjectProfit[]>("/dashboard/profit"),

  invoices: (status?: string) =>
    request<Invoice[]>(`/invoices${status ? `?status=${status}` : ""}`),

  uploadInvoice: (file: File, projectId?: number) => {
    const fd = new FormData();
    fd.append("file", file);
    if (projectId) fd.append("project_id", String(projectId));
    return request<Invoice>("/invoices/upload", { method: "POST", body: fd });
  },

  verifyInvoice: (id: number) =>
    request<Invoice>(`/invoices/${id}/verify`, { method: "POST" }),

  updateInvoice: (id: number, payload: Partial<Invoice>) =>
    request<Invoice>(`/invoices/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  // --- Bids ---
  bids: () => request<Bid[]>("/bids"),
  getBid: (id: number) => request<Bid>(`/bids/${id}`),
  createBid: (payload: Partial<Bid>) =>
    request<Bid>("/bids", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateBid: (id: number, payload: Partial<Bid>) =>
    request<Bid>(`/bids/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  // --- Projects ---
  getProject: (id: number) => request<Project>(`/projects/${id}`),
  updateProject: (id: number, payload: Partial<Project> & { member_ids?: number[] }) =>
    request<Project>(`/projects/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteProject: (id: number) => request<void>(`/projects/${id}`, { method: "DELETE" }),
  projectManagers: () => request<{ geo: string[]; dosco: string[] }>("/projects/managers"),
  // Lịch sử % tiến độ theo ngày (toàn dự án + từng phòng) để vẽ đường tiến độ.
  progressHistory: (projectId: number) =>
    request<ProgressHistory>(`/projects/${projectId}/progress-history`),
  createProject: (payload: Partial<Project>) =>
    request<Project>("/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  addProjectMember: (projectId: number, userId: number) =>
    request<Project>(`/projects/${projectId}/members`, {
      method: "POST",
      body: JSON.stringify({ user_id: userId }),
    }),
  removeProjectMember: (projectId: number, userId: number) =>
    request<Project>(`/projects/${projectId}/members/${userId}`, { method: "DELETE" }),
  setProjectLead: (projectId: number, leadId: number | null) =>
    request<Project>(`/projects/${projectId}/lead`, {
      method: "PUT",
      body: JSON.stringify({ lead_id: leadId }),
    }),
  getVcbRate: (force: boolean = false) =>
    request<{
      source: string;
      updated_at: string;
      jpy: { currency_code: string; currency_name: string; buy: number; transfer: number; sell: number };
      rates: Record<string, { currency_code: string; currency_name: string; buy: number; transfer: number; sell: number }>;
    }>(`/projects/exchange-rate/vcb${force ? "?force=true" : ""}`),
  getGlobalUnitPrice: () =>
    request<{ unit_price: number | null }>("/projects/revenue/global-unit-price"),
  // Giờ realtime gom theo NHÓM HẠNG MỤC từng dự án -> 9 cột Phòng Bản đồ ở tab Doanh thu.
  revenueGroupHours: (params?: { from?: string; to?: string }) => {
    const q = new URLSearchParams();
    if (params?.from) q.set("from_date", params.from);
    if (params?.to) q.set("to_date", params.to);
    const s = q.toString();
    return request<ProjectGroupHours>(`/projects/revenue/group-hours${s ? `?${s}` : ""}`);
  },
  // Time khách hàng THEO THÁNG của mọi dự án mình thấy: {project_id: {"YYYY-MM": giờ}}
  // -> cột Customer (Month) / Customer (All) ở tab Doanh thu.
  revenueClientHours: () => request<Record<string, Record<string, number>>>("/projects/revenue/client-hours"),
  // Giám đốc nhập Time khách hàng của 1 dự án trong 1 tháng; null/0 = xoá. Trả về tổng các tháng.
  setProjectClientHours: (projectId: number, month: string, hours: number | null) =>
    request<{ project_id: number; month: string; hours: number | null; total_hours: number }>(
      `/projects/${projectId}/client-hours/${month}`,
      { method: "PUT", body: JSON.stringify({ hours }) },
    ),
  setGlobalUnitPrice: (unitPrice: number | null) =>
    request<{ unit_price: number | null }>("/projects/revenue/global-unit-price", {
      method: "PUT",
      body: JSON.stringify({ unit_price: unitPrice }),
    }),

  // --- Contracts ---
  contracts: (projectId?: number) =>
    request<Contract[]>(`/contracts${projectId ? `?project_id=${projectId}` : ""}`),
  createContract: (payload: Partial<Contract>) =>
    request<Contract>("/contracts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // --- Payments ---
  payments: (contractId?: number) =>
    request<Payment[]>(`/payments${contractId ? `?contract_id=${contractId}` : ""}`),
  createPayment: (payload: Partial<Payment>) =>
    request<Payment>("/payments", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // --- Progress ---
  progress: (projectId?: number) =>
    request<Progress[]>(`/progress${projectId ? `?project_id=${projectId}` : ""}`),
  createProgress: (payload: Partial<Progress>) =>
    request<Progress>("/progress", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateProgress: (id: number, payload: Partial<Progress>) =>
    request<Progress>(`/progress/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteProgress: (id: number) =>
    request<void>(`/progress/${id}`, { method: "DELETE" }),

  // --- Project Items (Hạng mục dự toán / BOQ) ---
  projectItems: (projectId: number) =>
    request<ProjectItem[]>(`/project-items?project_id=${projectId}`),
  createProjectItem: (payload: Partial<ProjectItem> & { project_id: number; name: string }) =>
    request<ProjectItem>("/project-items", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateProjectItem: (id: number, payload: Partial<ProjectItem>) =>
    request<ProjectItem>(`/project-items/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  addProjectItemWorker: (itemId: number, userId: number) =>
    request<ProjectItem>(`/project-items/${itemId}/workers/${userId}`, {
      method: "POST",
    }),
  /** Gỡ người khỏi đầu việc; BE xóa luôn giờ họ đã khai trên chính đầu việc đó. */
  removeProjectItemWorker: (itemId: number, userId: number) =>
    request<ProjectItem>(`/project-items/${itemId}/workers/${userId}`, {
      method: "DELETE",
    }),
  deleteProjectItem: (id: number) =>
    request<void>(`/project-items/${id}`, { method: "DELETE" }),
  projectItemRatings: (projectId: number) =>
    request<ProjectItemRating[]>(`/project-items/ratings/all?project_id=${projectId}`),
  upsertProjectItemRating: (payload: { project_item_id: number; user_id: number; rating: number }) =>
    request<ProjectItemRating>("/project-items/ratings", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  copyProjectItemsTemplate: (targetProjectId: number, templateProjectId: number) =>
    request<{ message: string }>(`/project-items/copy-template?target_project_id=${targetProjectId}&template_project_id=${templateProjectId}`, {
      method: "POST",
    }),

  // --- Archive / Recycle Bin (Thùng rác & Khôi phục) ---
  getDeletedProjects: () => request<DeletedProject[]>("/archive/deleted-projects"),
  restoreProject: (projectId: number) =>
    request<Project>(`/archive/restore-project/${projectId}`, { method: "POST" }),
  getDeletedItems: (projectId?: number) =>
    request<DeletedItem[]>(`/archive/deleted-items${projectId ? `?project_id=${projectId}` : ""}`),
  restoreItem: (itemId: number) =>
    request<{ message: string }>(`/archive/restore-item/${itemId}`, { method: "POST" }),
  /** XÓA VĨNH VIỄN — không khôi phục lại được. Chỉ 3 cấp lãnh đạo gọi được. */
  purgeItem: (itemId: number) =>
    request<{ deleted_items: number }>(`/archive/purge-item/${itemId}`, { method: "DELETE" }),
  purgeProject: (projectId: number) =>
    request<{ deleted_project: string; deleted_items: number }>(
      `/archive/purge-project/${projectId}`,
      { method: "DELETE" }
    ),

  // --- Attendance (Chấm công) ---
  attendanceReconciliation: (fromDate: string, toDate: string, userId?: number) => {
    const qs = new URLSearchParams({ from_date: fromDate, to_date: toDate });
    if (userId !== undefined) qs.set("user_id", String(userId));
    return request<AttendanceReconciliation>(`/attendance/reconciliation?${qs}`);
  },
  setAttendancePermission: (payload: AttendancePermissionPayload) =>
    request<AttendanceReconciliationRow>("/attendance/reconciliation/override", { method: "PUT", body: JSON.stringify(payload) }),
  setAttendanceDayPermission: (payload: AttendanceDayPermissionPayload) =>
    request<AttendanceReconciliationRow>("/attendance/reconciliation/override-day", { method: "PUT", body: JSON.stringify(payload) }),
  setAttendanceForgotPunch: (payload: AttendanceForgotPunchPayload) =>
    request<AttendanceReconciliationRow>("/attendance/reconciliation/forgot-punch", { method: "PUT", body: JSON.stringify(payload) }),
  confirmAttendanceData: (payload: { work_date: string; session: AttendanceSession; reason: string }) =>
    request<AttendanceDataConfirmation>("/attendance/reconciliation/confirm-data", { method: "POST", body: JSON.stringify(payload) }),
  attendanceMe: (fromDate?: string, toDate?: string) => {
    const qs = new URLSearchParams();
    if (fromDate) qs.set("from_date", fromDate);
    if (toDate) qs.set("to_date", toDate);
    const s = qs.toString();
    return request<Attendance[]>(`/attendance/me${s ? `?${s}` : ""}`);
  },
  checkIn: () => request<Attendance>("/attendance/check-in", { method: "POST" }),
  checkOut: () => request<Attendance>("/attendance/check-out", { method: "POST" }),
  attendanceList: (params?: { user_id?: number; work_date?: string; from_date?: string; to_date?: string }) => {
    const qs = new URLSearchParams();
    if (params?.user_id) qs.set("user_id", String(params.user_id));
    if (params?.work_date) qs.set("work_date", params.work_date);
    if (params?.from_date) qs.set("from_date", params.from_date);
    if (params?.to_date) qs.set("to_date", params.to_date);
    const s = qs.toString();
    return request<Attendance[]>(`/attendance${s ? `?${s}` : ""}`);
  },
  updateAttendance: (id: number, data: { check_in?: string | null; check_out?: string | null; is_late_override?: boolean | null; note?: string | null }) =>
    request<Attendance>(`/attendance/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  attendanceSummary: (period?: string) =>
    request<AttendanceSummary[]>(`/attendance/summary${period ? `?period=${period}` : ""}`),
  importAttendance: (punches: { employee_ref: string; timestamp: string }[]) =>
    request<{ rows: number; matched: number; days_updated: number; days_no_checkout: number; unmatched: string[] }>(
      "/attendance/import",
      { method: "POST", body: JSON.stringify({ punches }) }
    ),
  // Đồng bộ tự động từ Yunatt (backend đăng nhập + kéo dữ liệu). Chạy lâu (~15-30s).
  syncYunatt: () => request<YunattSyncResult>("/attendance/sync-yunatt", { method: "POST" }),
  yunattPersons: () => request<YunattPerson[]>("/attendance/yunatt/persons"),
  yunattStatus: () => request<YunattSyncStatus | null>("/attendance/yunatt/status"),

  // --- Evaluations (Đánh giá) ---
  evaluationsReceived: () => request<Evaluation[]>("/evaluations/received"),
  evaluationsGiven: () => request<Evaluation[]>("/evaluations/given"),
  createEvaluation: (payload: { evaluatee_id: number; eval_date: string; project_id?: number | null; rating: number; comment?: string | null }) =>
    request<Evaluation>("/evaluations", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  // Bỏ sao: xoá phiếu CHUNG mình đã chấm 1 người trong khoảng ngày (bảng đánh giá tháng).
  deleteMyEvaluation: (evaluateeId: number, fromDate: string, toDate: string) =>
    request<void>(`/evaluations/mine?evaluatee_id=${evaluateeId}&from_date=${fromDate}&to_date=${toDate}`, { method: "DELETE" }),
  evaluationsSummary: (period: string) =>
    request<EvaluationSummary[]>(`/evaluations/summary?period=${period}`),
  evaluationsOverview: (fromDate: string, toDate: string) =>
    request<EvaluationOverviewRow[]>(`/evaluations/overview?from_date=${fromDate}&to_date=${toDate}`),
  // Bảng đánh giá tháng: số đối soát và Ý thức tự tính, CL/HN do Giám đốc nhập.
  evaluationMonthReviews: (fromMonth: string, toMonth: string) =>
    request<EvaluationMonthReview[]>(`/evaluations/month-reviews?from_month=${fromMonth}&to_month=${toMonth}`),
  // Giám đốc nhập/sửa 1 ô: gửi đúng trường cần đổi (null = xoá trắng).
  setEvaluationMonthReview: (
    userId: number,
    month: string,
    patch: Partial<Pick<EvaluationMonthReview, "score_quality" | "score_team">>,
  ) =>
    request<EvaluationMonthReview>(`/evaluations/month-reviews/${userId}/${month}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  // --- Đánh giá ĐỒNG NGHIỆP theo tháng (tab "Đánh giá") ---
  peerReviewsMine: (month: string) => request<PeerReview[]>(`/peer-reviews/mine?month=${month}`),
  savePeerReview: (payload: { evaluatee_id: number; month: string; kind: PeerReviewKind; scores: number[] }) =>
    request<PeerReview>("/peer-reviews", { method: "PUT", body: JSON.stringify(payload) }),
  deletePeerReview: (id: number) => request<void>(`/peer-reviews/${id}`, { method: "DELETE" }),
  peerReviewDetails: (evaluateeId: number, kind: PeerReviewKind, fromMonth: string, toMonth: string) =>
    request<PeerReviewDetails>(`/peer-reviews/details?evaluatee_id=${evaluateeId}&kind=${kind}&from_month=${fromMonth}&to_month=${toMonth}`),
  peerReviewSummary: (fromMonth: string, toMonth: string) =>
    request<PeerReviewSummaryRow[]>(`/peer-reviews/summary?from_month=${fromMonth}&to_month=${toMonth}`),

  // --- Đánh giá theo DỰ ÁN (chấm chéo 360°) ---
  projectEvaluations: (projectId: number) =>
    request<ProjectEvaluationView>(`/project-evaluations?project_id=${projectId}`),
  createProjectEvaluation: (payload: { project_id: number; evaluatee_id: number; rating: number; comment?: string | null }) =>
    request<ProjectEvaluation>("/project-evaluations", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // --- Partners (Đối tác) — chỉ Giám đốc ---
  partners: (type?: string) =>
    request<Partner[]>(`/partners${type ? `?type=${type}` : ""}`),
  createPartner: (payload: Partial<Partner> & { name: string }) =>
    request<Partner>("/partners", { method: "POST", body: JSON.stringify(payload) }),
  updatePartner: (id: number, payload: Partial<Partner>) =>
    request<Partner>(`/partners/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deletePartner: (id: number) =>
    request<void>(`/partners/${id}`, { method: "DELETE" }),

  // --- Payroll (Bảng lương) — chỉ Giám đốc ---
  salaryStaff: () => request<SalaryConfig[]>("/payroll/staff"),
  setSalary: (userId: number, payload: Partial<SalaryConfig>) =>
    request<SalaryConfig>(`/payroll/staff/${userId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  generatePayroll: (period: string) =>
    request<Payroll[]>(`/payroll/generate?period=${period}`, { method: "POST" }),
  payrollList: (period?: string) =>
    request<Payroll[]>(`/payroll${period ? `?period=${period}` : ""}`),
  payrollSharing: () => request<{ shared: boolean }>("/payroll/sharing"),
  setPayrollSharing: (shared: boolean) =>
    request<{ shared: boolean }>("/payroll/sharing", { method: "PATCH", body: JSON.stringify({ shared }) }),
  myPayroll: (period?: string) =>
    request<{ shared: boolean; items: Payroll[] }>(`/payroll/me${period ? `?period=${period}` : ""}`),

  // --- Tài chính (Giám đốc) ---
  financeSummary: () => request<FinanceSummary>("/finance/summary"),
  debts: () => request<DebtRow[]>("/finance/debts"),

  // --- Audit (Giám đốc) ---
  auditLogs: (limit = 200) => request<ActivityLog[]>(`/audit?limit=${limit}`),

  // --- Nghỉ phép ---
  createLeave: (payload: { from_date: string; to_date: string; leave_type?: string | null; reason?: string | null; allowed_arrival_time?: string | null }) =>
    request<LeaveRequest & { zalo?: { status: "sent" | "failed" | "skipped"; reason?: string } }>("/leave", { method: "POST", body: JSON.stringify(payload) }),
  leave: (id: number) => request<LeaveRequest>(`/leave/${id}`),
  myLeaves: () => request<LeaveRequest[]>("/leave/me"),
  /** Đơn nghỉ do CHÍNH TÔI duyệt (chỉ quản lý trở lên gọi được). */
  leavesDecidedByMe: () => request<LeaveRequest[]>("/leave/decided-by-me"),
  /** Tất cả các đơn nghỉ phép đã duyệt toàn công ty (xem theo tuần/tháng). */
  approvedLeaves: (params?: { from_date?: string; to_date?: string; month?: string }) => {
    const sp = new URLSearchParams();
    if (params?.from_date) sp.set("from_date", params.from_date);
    if (params?.to_date) sp.set("to_date", params.to_date);
    if (params?.month) sp.set("month", params.month);
    const qs = sp.toString();
    return request<LeaveRequest[]>(`/leave/approved${qs ? `?${qs}` : ""}`);
  },
  leaveList: (status?: string) => request<LeaveRequest[]>(`/leave${status ? `?status=${status}` : ""}`),
  decideLeave: (id: number, status: "APPROVED" | "REJECTED") =>
    request<LeaveRequest>(`/leave/${id}/decide`, { method: "POST", body: JSON.stringify({ status }) }),
  deleteLeave: (id: number) => request<{ message: string }>(`/leave/${id}`, { method: "DELETE" }),
  withdrawLeave: (id: number) => request<LeaveRequest>(`/leave/${id}/withdraw`, { method: "POST" }),
  leaveSchedule: (params?: { from_date?: string; to_date?: string; month?: string; status?: string }) => {
    const sp = new URLSearchParams();
    if (params?.from_date) sp.set("from_date", params.from_date);
    if (params?.to_date) sp.set("to_date", params.to_date);
    if (params?.month) sp.set("month", params.month);
    if (params?.status) sp.set("status", params.status);
    const qs = sp.toString();
    return request<LeaveRequest[]>(`/leave/schedule${qs ? `?${qs}` : ""}`);
  },
  saveStudentWeekSchedule: (payload: StudentWeekSchedulePayload) =>
    request<LeaveRequest[]>("/leave/student-week-schedule", { method: "POST", body: JSON.stringify(payload) }),
  leaveAnnouncements: () => request<LeaveAnnouncement[]>("/leave/announcements"),
  createLeaveAnnouncement: (payload: LeaveAnnouncementCreatePayload) =>
    request<LeaveAnnouncement & { notified_count?: number; zalo?: { status: "sent" | "failed" | "skipped"; reason?: string } }>(
      "/leave/announcements",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  deleteLeaveAnnouncement: (id: number) =>
    request<{ message: string }>(`/leave/announcements/${id}`, { method: "DELETE" }),

  // --- Thiết bị (Quản lý+) ---
  equipment: () => request<Equipment[]>("/equipment"),
  createEquipment: (payload: Partial<Equipment> & { name: string }) =>
    request<Equipment>("/equipment", { method: "POST", body: JSON.stringify(payload) }),
  updateEquipment: (id: number, payload: Partial<Equipment>) =>
    request<Equipment>(`/equipment/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  equipmentLogs: (equipmentId?: number) =>
    request<EquipmentLog[]>(`/equipment/logs${equipmentId ? `?equipment_id=${equipmentId}` : ""}`),
  createEquipmentLog: (payload: { equipment_id: number; project_id?: number | null; log_date?: string | null; hours_used?: number; fuel?: number; note?: string | null }) =>
    request<EquipmentLog>("/equipment/logs", { method: "POST", body: JSON.stringify(payload) }),

  // --- Đổi mật khẩu (BE trả token mới -> lưu lại để giữ phiên hiện tại, thiết bị khác bị đăng xuất) ---
  changePassword: async (old_password: string, new_password: string) => {
    const data = await request<{ access_token: string }>("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ old_password, new_password }),
    });
    if (data?.access_token) tokenStore.set(data.access_token);
    return data;
  },
  // Đăng xuất khỏi mọi thiết bị (vô hiệu token cũ); giữ phiên hiện tại bằng token mới.
  logoutAllDevices: async () => {
    const data = await request<{ access_token: string }>("/auth/logout-all", { method: "POST" });
    if (data?.access_token) tokenStore.set(data.access_token);
    return data;
  },

  // --- Hồ sơ thiết kế (cầu đường) — xem: mọi người; sửa: Quản lý+ ---
  designDocs: (params?: { project_id?: number; phase?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.project_id) qs.set("project_id", String(params.project_id));
    if (params?.phase) qs.set("phase", params.phase);
    if (params?.status) qs.set("status", params.status);
    const s = qs.toString();
    return request<DesignDocument[]>(`/design-docs${s ? `?${s}` : ""}`);
  },
  createDesignDoc: (payload: Partial<DesignDocument> & { project_id: number; phase: string; name: string }) =>
    request<DesignDocument>("/design-docs", { method: "POST", body: JSON.stringify(payload) }),
  updateDesignDoc: (id: number, payload: Partial<DesignDocument>) =>
    request<DesignDocument>(`/design-docs/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteDesignDoc: (id: number) =>
    request<void>(`/design-docs/${id}`, { method: "DELETE" }),

  // --- Timesheet (giờ làm thực tế theo dự án/ngày) ---
  timesheets: (params?: { from?: string; to?: string; userId?: number; projectId?: number }) => {
    const q = new URLSearchParams();
    if (params?.from) q.set("from_date", params.from);
    if (params?.to) q.set("to_date", params.to);
    if (params?.userId) q.set("user_id", String(params.userId));
    if (params?.projectId) q.set("project_id", String(params.projectId));
    const s = q.toString();
    return request<Timesheet[]>(`/timesheets${s ? `?${s}` : ""}`);
  },
  upsertTimesheet: (payload: { project_id: number; project_item_id?: number | null; work_date: string; hours: number; note?: string | null; user_id?: number }) =>
    request<Timesheet | { deleted: boolean }>("/timesheets", { method: "POST", body: JSON.stringify(payload) }),
  deleteTimesheet: (id: number) => request<void>(`/timesheets/${id}`, { method: "DELETE" }),
  clearWorkerHours: (payload: { project_id: number; user_id: number; project_item_id?: number | null }) =>
    request<{ deleted: number }>("/timesheets/clear-worker", { method: "POST", body: JSON.stringify(payload) }),

  // --- Phòng ban (danh mục) — xem: mọi người; thêm/đổi tên: Admin & Giám đốc ---
  departments: () => request<Department[]>("/departments"),
  createDepartment: (name: string) =>
    request<Department>("/departments", { method: "POST", body: JSON.stringify({ name }) }),
  renameDepartment: (id: number, name: string) =>
    request<Department>(`/departments/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),

  // --- Users ---
  users: () => request<User[]>("/auth/users"),
  createUser: (payload: Partial<User> & { email: string; full_name: string; password?: string }) =>
    request<User>("/auth/users", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateUser: (id: number, payload: Partial<User>) =>
    request<User>(`/auth/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  resetUserPassword: (id: number, new_password: string) =>
    request<void>(`/auth/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ new_password }),
    }),
  deleteUser: (id: number) => request<void>(`/auth/users/${id}`, { method: "DELETE" }),
  addUserToDept: (id: number, department: string) =>
    request<User>(`/auth/users/${id}/departments`, {
      method: "POST",
      body: JSON.stringify({ department }),
    }),
  removeUserFromDept: (id: number, department: string) =>
    request<User>(`/auth/users/${id}/departments?department=${encodeURIComponent(department)}`, {
      method: "DELETE",
    }),

  // --- Thông báo nội bộ ---
  notifications: (limit = 50) => request<Notification[]>(`/notifications/me?limit=${limit}`),
  unreadCount: () => request<{ count: number }>("/notifications/me/unread-count"),
  sendNotification: (payload: { title: string; body?: string | null; target: string; target_user_id?: number | null; target_department?: string | null }) =>
    request<NotificationSendResult>("/notifications", { method: "POST", body: JSON.stringify(payload) }),
  markNotificationRead: (id: number) => request<void>(`/notifications/${id}/read`, { method: "POST" }),
  markAllNotificationsRead: () => request<void>("/notifications/me/read-all", { method: "POST" }),
  deleteNotification: (id: number) => request<void>(`/notifications/${id}`, { method: "DELETE" }),

  // --- Giao việc / phân công ---
  // Lọc theo người nhận (assigneeId) HOẶC theo dự án (projectId — xem việc của mọi người trong dự án).
  assignments: (opts?: { assigneeId?: number; projectId?: number }) => {
    const p = new URLSearchParams();
    if (opts?.assigneeId) p.set("assignee_id", String(opts.assigneeId));
    if (opts?.projectId) p.set("project_id", String(opts.projectId));
    const qs = p.toString();
    return request<Assignment[]>(`/assignments${qs ? `?${qs}` : ""}`);
  },
  createAssignment: (payload: { assignee_id: number; title: string; description?: string | null; project_id?: number | null }) =>
    request<Assignment>("/assignments", { method: "POST", body: JSON.stringify(payload) }),
  updateAssignment: (id: number, payload: { status?: string; title?: string; description?: string | null }) =>
    request<Assignment>(`/assignments/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  deleteAssignment: (id: number) =>
    request<void>(`/assignments/${id}`, { method: "DELETE" }),

  // --- Đồng nghiệp: biệt danh riêng + gom team ---
  colleagues: () => request<Colleague[]>("/colleagues"),

  // SƠ ĐỒ TỔ CHỨC — ai cũng xem được; sửa thì backend chặn theo vai trò (403).
  orgChart: () => request<OrgChartOut>("/org-chart"),
  saveOrgChart: (data: OrgChartData) =>
    request<OrgChartOut>("/org-chart", { method: "PUT", body: JSON.stringify(data) }),
  nicknameMap: () => request<Record<string, string>>("/colleagues/nicknames"),
  setNickname: (userId: number, nickname: string | null) =>
    request<Colleague>(`/colleagues/${userId}/nickname`, { method: "PUT", body: JSON.stringify({ nickname }) }),
  addToTeam: (userId: number) => request<Colleague>(`/colleagues/${userId}/team`, { method: "POST" }),
  removeFromTeam: (userId: number) => request<Colleague>(`/colleagues/${userId}/team`, { method: "DELETE" }),

  // --- Chat (nhắn tin nội bộ) ---
  chatConversations: () => request<Conversation[]>("/chat/conversations"),
  chatUnreadCount: () => request<{ count: number }>("/chat/unread-count"),
  createConversation: (payload: { type: string; member_ids: number[]; title?: string | null }) =>
    request<Conversation>("/chat/conversations", { method: "POST", body: JSON.stringify(payload) }),
  chatMessages: (id: number, before?: number) =>
    request<ChatMessage[]>(`/chat/conversations/${id}/messages${before ? `?before=${before}` : ""}`),
  sendChatMessage: (id: number, body: string) =>
    request<ChatMessage>(`/chat/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ body }) }),
  markConversationRead: (id: number) =>
    request<void>(`/chat/conversations/${id}/read`, { method: "POST" }),
  projectConversation: (projectId: number) =>
    request<Conversation>(`/chat/project/${projectId}`),
  reactToMessage: (messageId: number, emoji: string) =>
    request<ChatMessage>(`/chat/messages/${messageId}/reaction`, {
      method: "PUT",
      body: JSON.stringify({ emoji }),
    }),
  removeReaction: (messageId: number) =>
    request<ChatMessage>(`/chat/messages/${messageId}/reaction`, { method: "DELETE" }),
  renameConversation: (id: number, title: string) =>
    request<Conversation>(`/chat/conversations/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),
  addConversationMembers: (id: number, memberIds: number[]) =>
    request<Conversation>(`/chat/conversations/${id}/members`, {
      method: "POST",
      body: JSON.stringify({ member_ids: memberIds }),
    }),
  removeConversationMember: (id: number, userId: number) =>
    request<void>(`/chat/conversations/${id}/members/${userId}`, { method: "DELETE" }),
};

