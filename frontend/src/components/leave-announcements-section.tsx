"use client";

import { useMemo, useState } from "react";
import {
  BuildingOffice2Icon,
  CalendarDaysIcon,
  MegaphoneIcon,
  PaperAirplaneIcon,
  TrashIcon,
  UserGroupIcon,
} from "@heroicons/react/24/outline";
import { api } from "@/lib/api";
import { PRESET_DEPARTMENTS } from "@/lib/departments";
import { formatDate } from "@/lib/format";
import {
  ANNOUNCEMENT_PRESET_TITLES,
  countDepartmentMembers,
  countTargetRecipients,
  formatAnnouncementDuration,
  mergeDepartmentOptions,
} from "@/lib/leave-announcements";
import { isDirector } from "@/lib/roles";
import type {
  Department,
  LeaveAnnouncement,
  LeaveAnnouncementScope,
  User,
} from "@/lib/types";

interface LeaveAnnouncementsSectionProps {
  me: User;
  users: User[];
  departments: Department[];
  announcements: LeaveAnnouncement[];
  onCreated: (created: LeaveAnnouncement) => void;
  onDeleted: (id: number) => void;
}

function ScopeBadges({ item }: { item: LeaveAnnouncement }) {
  if (item.target_scope === "COMPANY") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700">
        <BuildingOffice2Icon className="h-3.5 w-3.5" />
        Cả công ty
      </span>
    );
  }
  const list = item.departments || [];
  return (
    <div className="flex flex-wrap gap-1">
      {list.map((dept) => (
        <span
          key={dept}
          className="inline-flex items-center gap-1 rounded-full border border-amber/30 bg-amber/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-deep"
        >
          <UserGroupIcon className="h-3 w-3" />
          {dept}
        </span>
      ))}
    </div>
  );
}

export default function LeaveAnnouncementsSection({
  me,
  users,
  departments,
  announcements,
  onCreated,
  onDeleted,
}: LeaveAnnouncementsSectionProps) {
  const director = isDirector(me.role);

  const [scope, setScope] = useState<LeaveAnnouncementScope>("COMPANY");
  const [selectedDepts, setSelectedDepts] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [leaveType, setLeaveType] = useState<"FULL" | "MORNING" | "AFTERNOON">("FULL");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const departmentOptions = useMemo(
    () =>
      mergeDepartmentOptions(
        departments.map((d) => d.name),
        users,
        PRESET_DEPARTMENTS,
      ),
    [departments, users],
  );

  const companyRecipientCount = useMemo(
    () => countTargetRecipients("COMPANY", [], users, me.id),
    [users, me.id],
  );

  const recipientCount = useMemo(
    () => countTargetRecipients(scope, selectedDepts, users, me.id),
    [scope, selectedDepts, users, me.id],
  );

  function toggleDept(dept: string) {
    setSelectedDepts((prev) =>
      prev.includes(dept) ? prev.filter((item) => item !== dept) : [...prev, dept],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanedTitle = title.trim();
    if (!cleanedTitle) {
      setError("Vui lòng nhập tiêu đề / lý do nghỉ phép chung.");
      return;
    }
    if (!fromDate || !toDate) {
      setError("Vui lòng chọn đầy đủ ngày bắt đầu và ngày kết thúc.");
      return;
    }
    if (toDate < fromDate) {
      setError("Ngày kết thúc phải sau hoặc bằng ngày bắt đầu.");
      return;
    }
    if (scope === "DEPARTMENTS" && selectedDepts.length === 0) {
      setError("Vui lòng chọn ít nhất một phòng ban.");
      return;
    }

    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const created = await api.createLeaveAnnouncement({
        title: cleanedTitle,
        from_date: fromDate,
        to_date: toDate,
        leave_type: leaveType,
        target_scope: scope,
        departments: scope === "DEPARTMENTS" ? selectedDepts : [],
        note: note.trim() || null,
      });
      onCreated(created);
      const count = created.notified_count ?? recipientCount;
      setSuccessMsg(
        count > 0
          ? `Đã đăng thông báo nghỉ phép chung và gửi thông báo tới ${count} nhân sự.`
          : "Đã đăng thông báo nghỉ phép chung.",
      );
      setTitle("");
      setFromDate("");
      setToDate("");
      setLeaveType("FULL");
      setNote("");
      setSelectedDepts([]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Không thể gửi thông báo nghỉ phép chung, vui lòng thử lại.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(item: LeaveAnnouncement) {
    if (deletingId !== null) return;
    if (
      !window.confirm(
        `Xóa thông báo "${item.title}" (${formatDate(item.from_date)} → ${formatDate(item.to_date)})?`,
      )
    ) {
      return;
    }
    setDeletingId(item.id);
    setError(null);
    setSuccessMsg(null);
    try {
      await api.deleteLeaveAnnouncement(item.id);
      onDeleted(item.id);
      setSuccessMsg("Đã xóa thông báo nghỉ phép chung.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không thể xóa thông báo.");
    } finally {
      setDeletingId(null);
    }
  }

  // Nhân viên / Quản lý: chỉ hiện thẻ thông báo khi có lịch nghỉ chung áp dụng cho mình
  if (!director) {
    if (announcements.length === 0) return null;
    return (
      <section
        className="mt-4 rounded-xl2 border border-amber/40 bg-amber/5 p-4 shadow-card"
        aria-label="Thông báo nghỉ phép chung"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MegaphoneIcon className="h-5 w-5 text-amber-deep" />
            <h2 className="text-sm font-bold text-ink">Thông báo nghỉ phép chung</h2>
          </div>
          <span className="rounded-full bg-amber/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-deep">
            {announcements.length} thông báo
          </span>
        </div>
        <div className="mt-3 grid gap-2.5 md:grid-cols-2">
          {announcements.map((item) => (
            <article
              key={item.id}
              className="rounded-xl border border-line bg-white p-3.5 shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="text-sm font-bold text-ink">{item.title}</h3>
                <ScopeBadges item={item} />
              </div>
              <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-steel">
                <CalendarDaysIcon className="h-4 w-4 shrink-0" />
                <span>
                  {formatDate(item.from_date)} → {formatDate(item.to_date)}
                </span>
                <span className="text-muted">•</span>
                <span>{formatAnnouncementDuration(item)}</span>
              </p>
              {item.note && (
                <p className="mt-2 rounded-lg bg-paper px-2.5 py-1.5 text-xs text-slate-700 whitespace-pre-wrap">
                  {item.note}
                </p>
              )}
              <p className="mt-2 text-[11px] text-muted">
                Thông báo bởi {item.created_by_name || "Ban Giám đốc"}
              </p>
            </article>
          ))}
        </div>
      </section>
    );
  }

  // Giám đốc & Admin: khu vực riêng tạo + quản lý thông báo nghỉ phép chung
  return (
    <section
      className="mt-4 rounded-xl2 border border-steel/30 bg-white p-4 shadow-card lg:p-6"
      aria-label="Thông báo nghỉ phép chung"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-ink text-amber shadow-sm">
            <MegaphoneIcon className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm lg:text-base font-bold text-ink">
                Thông báo nghỉ phép chung
              </h2>
              <span className="rounded-full border border-steel/30 bg-steel/10 px-2.5 py-0.5 text-[11px] font-semibold text-steel">
                Giám đốc &amp; Admin
              </span>
            </div>
            <p className="text-[11px] text-muted">
              Chọn cả công ty hoặc từng phòng ban để gửi lịch nghỉ phép chung và thông báo tới nhân sự.
            </p>
          </div>
        </div>
        <span className="rounded-full bg-paper px-3 py-1 text-xs font-semibold text-ink border border-line">
          {announcements.length} thông báo đã gửi
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {/* Chọn phạm vi: Cả công ty hoặc Từng phòng ban */}
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-muted">
            Phạm vi gửi lịch nghỉ *
          </label>
          <div className="mt-1.5 grid gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setScope("COMPANY")}
              className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition ${
                scope === "COMPANY"
                  ? "border-steel bg-steel/5 text-ink ring-1 ring-steel"
                  : "border-line bg-white text-slate-600 hover:bg-paper"
              }`}
            >
              <span className="flex items-center gap-2 text-xs font-bold">
                <BuildingOffice2Icon className="h-4 w-4 text-steel" />
                Cả công ty
              </span>
              <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold text-muted">
                {companyRecipientCount} nhân sự
              </span>
            </button>
            <button
              type="button"
              onClick={() => setScope("DEPARTMENTS")}
              className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left transition ${
                scope === "DEPARTMENTS"
                  ? "border-steel bg-steel/5 text-ink ring-1 ring-steel"
                  : "border-line bg-white text-slate-600 hover:bg-paper"
              }`}
            >
              <span className="flex items-center gap-2 text-xs font-bold">
                <UserGroupIcon className="h-4 w-4 text-amber-deep" />
                Chọn từng phòng ban
              </span>
              <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold text-muted">
                {selectedDepts.length > 0 ? `Đã chọn ${selectedDepts.length}` : "Chọn 1 hoặc nhiều"}
              </span>
            </button>
          </div>

          {scope === "DEPARTMENTS" && (
            <div className="mt-2.5 rounded-xl border border-line bg-paper/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-ink">
                  Chọn phòng ban áp dụng ({selectedDepts.length}/{departmentOptions.length})
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedDepts(departmentOptions)}
                    className="text-[11px] font-semibold text-steel hover:underline"
                  >
                    Chọn tất cả
                  </button>
                  <span className="text-line">|</span>
                  <button
                    type="button"
                    onClick={() => setSelectedDepts([])}
                    className="text-[11px] font-semibold text-muted hover:underline"
                  >
                    Bỏ chọn
                  </button>
                </div>
              </div>
              {departmentOptions.length === 0 ? (
                <p className="mt-2 text-xs text-muted">Chưa có danh mục phòng ban.</p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {departmentOptions.map((dept) => {
                    const checked = selectedDepts.includes(dept);
                    const memberCount = countDepartmentMembers(dept, users, me.id);
                    return (
                      <label
                        key={dept}
                        className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                          checked
                            ? "border-steel bg-white text-ink shadow-sm ring-1 ring-steel/40"
                            : "border-line bg-white/80 text-slate-600 hover:bg-white"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleDept(dept)}
                          className="h-3.5 w-3.5 accent-steel"
                        />
                        <span>{dept}</span>
                        <span className="rounded bg-paper px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                          {memberCount}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Thông tin lịch nghỉ */}
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label className="block text-[11px] font-semibold text-muted">
              Tiêu đề / Lý do nghỉ chung *
            </label>
            <input
              type="text"
              required
              maxLength={255}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VD: Nghỉ lễ 30/4 - 1/5, Nghỉ mát công ty..."
              className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-xs outline-none focus:border-steel"
            />
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {ANNOUNCEMENT_PRESET_TITLES.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setTitle(preset)}
                  className="rounded-md border border-line bg-paper px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:border-steel hover:text-ink"
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-muted">Từ ngày *</label>
            <input
              type="date"
              required
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                if (!toDate || toDate < e.target.value) setToDate(e.target.value);
              }}
              className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-xs outline-none focus:border-steel"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-muted">Đến ngày *</label>
            <input
              type="date"
              required
              min={fromDate || undefined}
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-xs outline-none focus:border-steel"
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="block text-[11px] font-semibold text-muted">Thời gian nghỉ *</label>
            <select
              value={leaveType}
              onChange={(e) => setLeaveType(e.target.value as "FULL" | "MORNING" | "AFTERNOON")}
              className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-xs font-medium outline-none focus:border-steel"
            >
              <option value="FULL">Cả ngày</option>
              <option value="MORNING">Buổi sáng</option>
              <option value="AFTERNOON">Buổi chiều</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-[11px] font-semibold text-muted">
              Ghi chú / Hướng dẫn thêm <span className="font-normal">(tùy chọn)</span>
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="VD: Các bộ phận bàn giao công việc trước 17h ngày hôm trước..."
              className="mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-xs outline-none focus:border-steel"
            />
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-lg border border-bad/30 bg-bad/10 px-3 py-2 text-xs font-semibold text-bad"
          >
            {error}
          </p>
        )}
        {successMsg && (
          <p
            role="status"
            className="rounded-lg border border-ok/30 bg-ok/10 px-3 py-2 text-xs font-semibold text-ink"
          >
            {successMsg}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-[11px] text-muted">
            {scope === "COMPANY" ? (
              <>
                Gửi thông báo tới <b className="text-ink">cả công ty</b> ({recipientCount} nhân sự đang hoạt động).
              </>
            ) : selectedDepts.length === 0 ? (
              "Chưa chọn phòng ban nào."
            ) : (
              <>
                Gửi thông báo tới <b className="text-ink">{selectedDepts.length} phòng ban</b> ({recipientCount} nhân sự).
              </>
            )}
          </p>
          <button
            type="submit"
            disabled={
              saving ||
              !title.trim() ||
              !fromDate ||
              !toDate ||
              (scope === "DEPARTMENTS" && selectedDepts.length === 0)
            }
            className="flex items-center gap-1.5 rounded-xl2 bg-ink px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-ink/90 disabled:opacity-50"
          >
            <PaperAirplaneIcon className="h-4 w-4 text-amber" />
            {saving ? "Đang gửi thông báo…" : "Gửi thông báo nghỉ chung"}
          </button>
        </div>
      </form>

      {/* Danh sách thông báo nghỉ phép chung đã tạo */}
      <div className="mt-6 border-t border-line pt-4">
        <h3 className="text-xs font-bold uppercase tracking-wide text-muted">
          Lịch thông báo nghỉ phép chung đã đăng ({announcements.length})
        </h3>

        {announcements.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-line bg-paper/50 p-5 text-center text-xs text-muted">
            Chưa có thông báo nghỉ phép chung nào.
          </p>
        ) : (
          <>
            <div className="mt-3 space-y-2 lg:hidden">
              {announcements.map((item) => (
                <article
                  key={item.id}
                  className="rounded-xl border border-line bg-paper/40 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-bold text-ink">{item.title}</p>
                    <button
                      type="button"
                      disabled={deletingId === item.id}
                      onClick={() => handleDelete(item)}
                      className="rounded-lg bg-bad/10 p-1.5 text-bad disabled:opacity-50"
                      title="Xóa thông báo"
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="mt-2">
                    <ScopeBadges item={item} />
                  </div>
                  <p className="mt-2 text-xs text-slate-700">
                    {formatDate(item.from_date)} → {formatDate(item.to_date)} •{" "}
                    <b>{formatAnnouncementDuration(item)}</b>
                  </p>
                  {item.note && <p className="mt-1.5 text-xs text-muted">{item.note}</p>}
                  <p className="mt-2 text-[11px] text-muted">
                    Tạo bởi {item.created_by_name || "Ban Giám đốc"} • {formatDate(item.created_at)}
                  </p>
                </article>
              ))}
            </div>

            <div className="mt-3 hidden overflow-x-auto rounded-xl border border-line lg:block">
              <table className="w-full min-w-[760px] border-collapse text-sm">
                <thead>
                  <tr className="bg-paper text-left text-[11px] uppercase tracking-wide text-muted">
                    <th className="border-b border-line px-3 py-2">Tiêu đề / Lý do</th>
                    <th className="border-b border-line px-3 py-2">Phạm vi</th>
                    <th className="border-b border-line px-3 py-2">Từ ngày</th>
                    <th className="border-b border-line px-3 py-2">Đến ngày</th>
                    <th className="border-b border-line px-3 py-2">Thời gian</th>
                    <th className="border-b border-line px-3 py-2">Ghi chú</th>
                    <th className="border-b border-line px-3 py-2">Người gửi</th>
                    <th className="border-b border-line px-3 py-2 text-center w-20">Xóa</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {announcements.map((item) => (
                    <tr key={item.id} className="text-xs hover:bg-paper/60">
                      <td className="px-3 py-2.5 font-bold text-ink">{item.title}</td>
                      <td className="px-3 py-2.5">
                        <ScopeBadges item={item} />
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {formatDate(item.from_date)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {formatDate(item.to_date)}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap font-medium text-steel">
                        {formatAnnouncementDuration(item)}
                      </td>
                      <td className="px-3 py-2.5 text-muted max-w-xs truncate" title={item.note || ""}>
                        {item.note || "—"}
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap text-slate-700">
                        {item.created_by_name || "—"}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <button
                          type="button"
                          disabled={deletingId === item.id}
                          onClick={() => handleDelete(item)}
                          className="inline-flex items-center gap-1 rounded-lg bg-bad/10 px-2.5 py-1 text-[11px] font-semibold text-bad hover:bg-bad/15 disabled:opacity-50"
                        >
                          <TrashIcon className="h-3.5 w-3.5" />
                          Xóa
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

