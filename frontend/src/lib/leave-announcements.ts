import type { LeaveAnnouncement, LeaveAnnouncementScope, User } from "./types";

export const ANNOUNCEMENT_LEAVE_TYPE_LABEL: Record<string, string> = {
  FULL: "Cả ngày",
  MORNING: "Buổi sáng",
  AFTERNOON: "Buổi chiều",
};

export const ANNOUNCEMENT_PRESET_TITLES = [
  "Nghỉ lễ theo quy định",
  "Nghỉ mát công ty",
  "Nghỉ bù",
  "Bảo trì / Ngưng làm việc",
];

function normDept(value: string | null | undefined): string {
  return (value || "").trim().replace(/\s+/g, " ").toLocaleLowerCase("vi");
}

function splitDeptTokens(value: string | null | undefined): string[] {
  return (value || "")
    .split(",")
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

/**
 * Hợp nhất danh sách phòng ban từ bảng departments và danh sách user,
 * loại bỏ trùng lặp không phân biệt hoa/thường và khoảng trắng.
 */
export function mergeDepartmentOptions(
  apiDepartments: string[],
  users: Pick<User, "department">[],
  presetDepartments: string[] = [],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  const pushUnique = (raw: string | null | undefined) => {
    const cleaned = (raw || "").trim().replace(/\s+/g, " ");
    if (!cleaned) return;
    const key = normDept(cleaned);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(cleaned);
  };

  apiDepartments.forEach(pushUnique);
  users.forEach((u) => {
    splitDeptTokens(u.department).forEach(pushUnique);
  });
  if (result.length === 0) {
    presetDepartments.forEach(pushUnique);
  }
  return result;
}

/** Đếm số nhân sự đang hoạt động (trừ người tạo) sẽ nhận thông báo. */
export function countTargetRecipients(
  scope: LeaveAnnouncementScope,
  selectedDepartments: string[],
  users: Pick<User, "id" | "department" | "is_active">[],
  excludeUserId?: number,
): number {
  const activeUsers = users.filter(
    (u) => u.is_active !== false && (excludeUserId == null || u.id !== excludeUserId),
  );
  if (scope === "COMPANY") {
    return activeUsers.length;
  }
  const targetKeys = new Set(selectedDepartments.map(normDept).filter(Boolean));
  if (targetKeys.size === 0) return 0;
  return activeUsers.filter((u) =>
    splitDeptTokens(u.department).some((d) => targetKeys.has(normDept(d))),
  ).length;
}

/** Đếm số nhân sự đang hoạt động thuộc một phòng ban cụ thể. */
export function countDepartmentMembers(
  department: string,
  users: Pick<User, "id" | "department" | "is_active">[],
  excludeUserId?: number,
): number {
  const key = normDept(department);
  if (!key) return 0;
  return users.filter(
    (u) =>
      u.is_active !== false &&
      (excludeUserId == null || u.id !== excludeUserId) &&
      splitDeptTokens(u.department).some((d) => normDept(d) === key),
  ).length;
}

export function formatAnnouncementDuration(
  item: Pick<LeaveAnnouncement, "days" | "leave_type">,
): string {
  const typeLabel = ANNOUNCEMENT_LEAVE_TYPE_LABEL[item.leave_type] || "Cả ngày";
  if (item.leave_type === "MORNING" || item.leave_type === "AFTERNOON") {
    return `${item.days} ngày (${typeLabel})`;
  }
  return `${item.days} ngày (${typeLabel})`;
}

