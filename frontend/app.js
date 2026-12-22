let reminders = [];

const list = document.querySelector("#reminder-list");
const modal = document.querySelector("#modal-backdrop");
const dateInput = document.querySelector("#reminder-date");
const hourInput = document.querySelector("#reminder-hour");
const minuteInput = document.querySelector("#reminder-minute");
const periodInput = document.querySelector("#reminder-period");
let activeFilter = "all";
let activeView = "today";
const defaultLists = [
  { id: "personal", name: "Personal", color: "peach" },
  { id: "work", name: "Work", color: "blue" },
  { id: "health", name: "Health", color: "green" }
];
let activeSession = null;
let lists = defaultLists.map((item) => ({ ...item }));

const clockIcon = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
const checkIcon = '<svg viewBox="0 0 24 24"><path d="m6 12 4 4 8-8"/></svg>';
const trashIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v5m4-5v5"/></svg>';
const mailIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>';
const editIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const pendingCreates = new Map();
let pendingMutations = 0;
let editingReminderId = null;
let activeUserName = "";
let smtpConfigured = false;
const completionToasts = [
  "Nice work! One more win.",
  "Checked off — keep the momentum!",
  "Way to go! You're making great progress.",
  "Done and dusted!"
];
let completionToastIndex = 0;

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function getEmptyStateHtml(view, hasSearch) {
  if (hasSearch) {
    return '<div class="empty"><strong>No matching reminders</strong><p>Try a different keyword or switch filters.</p></div>';
  }
  if (view === "today") {
    return '<div class="empty"><strong>You\'re all caught up for today!</strong><p>Enjoy the breathing room, or add something bright to aim for.</p></div>';
  }
  if (view === "upcoming") {
    return '<div class="empty"><strong>Clear skies ahead</strong><p>Nothing scheduled for later yet — plan ahead whenever you like.</p></div>';
  }
  return '<div class="empty"><strong>Your wins will shine here</strong><p>Check off a reminder to celebrate your progress.</p></div>';
}

function updateOptimismBanner(todayDone, todayTotal) {
  const note = document.querySelector("#optimism-note");
  const momentumLabel = document.querySelector("#momentum-label");
  const momentumValue = document.querySelector("#momentum-value");
  const momentumFill = document.querySelector("#momentum-fill");
  const momentumTrack = document.querySelector("#momentum-track");

  const firstName = activeUserName ? `, ${activeUserName.split(" ")[0]}` : "";
  const greeting = `${getGreeting()}${firstName}`;

  if (todayTotal === 0) {
    note.textContent = `${greeting} — a clean slate to focus on what matters.`;
    momentumLabel.textContent = "Fresh slate for today";
    momentumValue.textContent = "Ready";
    momentumFill.style.width = "0%";
    momentumTrack.setAttribute("aria-valuenow", "0");
    return;
  }

  const pct = Math.round((todayDone / todayTotal) * 100);
  if (todayDone === todayTotal) {
    note.textContent = `${greeting} — everything on today's list is complete!`;
    momentumLabel.textContent = `All ${todayTotal} today wins complete`;
  } else {
    const remaining = todayTotal - todayDone;
    note.textContent = `${greeting} — ${remaining} ${remaining === 1 ? "step" : "steps"} left for a great day.`;
    momentumLabel.textContent = `Today's momentum · ${todayDone} of ${todayTotal} done`;
  }
  momentumValue.textContent = `${pct}%`;
  momentumFill.style.width = `${pct}%`;
  momentumTrack.setAttribute("aria-valuenow", String(pct));
}

function render() {
  renderLists();
  const search = document.querySelector("#search-input").value.trim().toLowerCase();
  const today = getLocalDateKey(new Date());
  const viewItems = reminders.filter((item) => {
    const itemDate = normalizeDate(item.date);
    const matchesView =
      activeView === "today" ? itemDate <= today && !item.completed :
      activeView === "upcoming" ? itemDate > today && !item.completed :
      activeView === "completed" ? item.completed :
      true;
    const matchesSearch = !search || item.title.toLowerCase().includes(search);
    return matchesView && matchesSearch;
  });
  const filtered = viewItems.filter(
    (item) => activeFilter === "all" || item.category === activeFilter
  );

  list.innerHTML = filtered.length ? filtered.map((item, index) => {
    const itemDate = normalizeDate(item.date);
    const isOverdue = !item.completed && itemDate < today;
    const statusBadge = item.pending
      ? '<span class="sync-badge">Saving…</span>'
      : `${isOverdue ? '<span class="overdue-badge">Overdue</span>' : ""}${item.emailNotified ? '<span class="emailed-badge">Emailed</span>' : ""}`;
    return `
    <article class="reminder-item ${item.completed ? "completed" : ""} ${item.pending ? "pending" : ""}" data-id="${item.id}" style="animation-delay:${index * 35}ms">
      <button class="check" aria-label="${item.completed ? "Mark incomplete" : "Complete reminder"}">${checkIcon}</button>
      <div class="reminder-copy">
        <span class="reminder-title">${escapeHtml(item.title)}${statusBadge}</span>
        ${item.message ? `<p class="reminder-message">${escapeHtml(item.message)}</p>` : ""}
        <div class="meta">
          <span class="category ${escapeHtml(item.category)}">${escapeHtml(capitalize(item.category))}</span>
          <span>•</span>
          <span>${formatDate(item.date)}</span>
          <span>•</span>
          <span class="time">${clockIcon}${escapeHtml(item.time)}</span>
        </div>
      </div>
      <div class="reminder-actions">
        ${!item.pending ? `<button class="edit-reminder" aria-label="Edit reminder" title="Update reminder">${editIcon}</button>` : ""}
        ${!item.completed && !item.pending ? `<button class="email-reminder" aria-label="Email reminder" title="Send reminder email">${mailIcon}</button>` : ""}
        <button class="delete-reminder" aria-label="Delete reminder" title="Delete reminder">${trashIcon}</button>
      </div>
    </article>
  `;
  }).join("") : getEmptyStateHtml(activeView, Boolean(search));

  const todayItems = reminders.filter((r) => !r.completed && normalizeDate(r.date) <= today);
  const todayCompleted = reminders.filter((r) => r.completed && normalizeDate(r.date) === today);
  const upcomingItems = reminders.filter((r) => !r.completed && normalizeDate(r.date) > today);
  const completedItems = reminders.filter((r) => r.completed);
  document.querySelector("#all-count").textContent = viewItems.length;
  document.querySelector("#today-count").textContent = todayItems.length;
  document.querySelector("#due-today").textContent = todayItems.length;
  document.querySelector("#upcoming-count").textContent = upcomingItems.length;
  document.querySelector("#completed-count").textContent = completedItems.length;
  updateOptimismBanner(todayCompleted.length, todayItems.length + todayCompleted.length);
}

function getLocalDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeDate(date) {
  if (!date || date === "Today") return getLocalDateKey(new Date());
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : getLocalDateKey(new Date());
}

function formatDate(date) {
  const key = normalizeDate(date);
  const today = getLocalDateKey(new Date());
  if (key === today) return "Today";
  const parsed = new Date(`${key}T12:00:00`);
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function escapeHtml(value) {
  const element = document.createElement("div");
  element.textContent = value;
  return element.innerHTML;
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function getListsStorageKey(email) {
  return email ? `remindly-lists:${email.toLowerCase()}` : "remindly-lists";
}

function loadListsForUser(email) {
  const saved = JSON.parse(localStorage.getItem(getListsStorageKey(email)) || "null");
  lists = Array.isArray(saved) && saved.length > 0
    ? saved
    : defaultLists.map((item) => ({ ...item }));
}

function saveLists() {
  const key = getListsStorageKey(activeSession && activeSession.email);
  localStorage.setItem(key, JSON.stringify(lists));
}

function slugify(value) {
  const slug = value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug || `list-${Date.now()}`;
}

function renderLists() {
  const container = document.querySelector("#list-container");
  container.innerHTML = lists.map((list) => {
    const count = reminders.filter((reminder) => !reminder.completed && reminder.category === list.id).length;
    return `
      <div class="list-item" data-list="${escapeHtml(list.id)}">
        <button class="list-main" data-list="${escapeHtml(list.id)}">
          <span class="dot ${escapeHtml(list.color)}" style="background:${escapeHtml(list.color)}"></span>
          <span>${escapeHtml(list.name)}</span>
        </button>
        <b>${count}</b>
        <button class="remove-list" data-remove="${escapeHtml(list.id)}" aria-label="Delete ${escapeHtml(list.name)}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v5m4-5v5"/></svg>
        </button>
      </div>
    `;
  }).join("");

  const select = document.querySelector("#reminder-list-select");
  const current = select.value;
  select.innerHTML = lists.map((list) =>
    `<option value="${escapeHtml(list.id)}">${escapeHtml(list.name)}</option>`
  ).join("");
  if (lists.some((list) => list.id === current)) select.value = current;

  const tabs = document.querySelector("#main-tabs");
  tabs.innerHTML = `
    <button class="tab ${activeFilter === "all" ? "active" : ""}" data-filter="all">All <b id="all-count">0</b></button>
    ${lists.map((list) => `
      <button class="tab ${activeFilter === list.id ? "active" : ""}" data-filter="${escapeHtml(list.id)}">${escapeHtml(list.name)}</button>
    `).join("")}
  `;
}

const listModal = document.querySelector("#list-modal-backdrop");
const listNameInput = document.querySelector("#list-name");
const deleteListModal = document.querySelector("#delete-list-modal-backdrop");
let pendingDeleteListId = null;

document.querySelector("#add-list").addEventListener("click", () => {
  listModal.hidden = false;
  listNameInput.value = "";
  listNameInput.focus();
});

document.querySelector("#close-list-modal").addEventListener("click", () => {
  listModal.hidden = true;
});

listModal.addEventListener("click", (event) => {
  if (event.target === listModal) listModal.hidden = true;
});

document.querySelector("#list-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = listNameInput.value;
  if (!name || !name.trim()) return;
  const cleanName = name.trim();
  const id = slugify(cleanName);
  if (lists.some((list) => list.id === id || list.name.toLowerCase() === cleanName.toLowerCase())) {
    showToast("A list with that name already exists");
    return;
  }
  const palette = ["peach", "#7187cb", "#64b79a", "#d59bca", "#d3a85d"];
  lists.push({ id, name: cleanName, color: palette[(lists.length) % palette.length] });
  saveLists();
  renderLists();
  listModal.hidden = true;
  showToast("List added");
});

document.querySelector("#cancel-delete-list").addEventListener("click", () => {
  pendingDeleteListId = null;
  deleteListModal.hidden = true;
});

deleteListModal.addEventListener("click", (event) => {
  if (event.target === deleteListModal) {
    pendingDeleteListId = null;
    deleteListModal.hidden = true;
  }
});

document.querySelector("#confirm-delete-list").addEventListener("click", () => {
  if (!pendingDeleteListId) return;
  const id = pendingDeleteListId;
  lists = lists.filter((list) => list.id !== id);
  if (activeFilter === id) activeFilter = "all";
  document.querySelectorAll(".tab").forEach((tab) =>
    tab.classList.toggle("active", tab.dataset.filter === "all")
  );
  pendingDeleteListId = null;
  deleteListModal.hidden = true;
  saveLists();
  renderLists();
  render();
  showToast("List deleted");
});

document.querySelector("#list-container").addEventListener("click", (event) => {
  const removeButton = event.target.closest("[data-remove]");
  if (removeButton) {
    const id = removeButton.dataset.remove;
    const list = lists.find((entry) => entry.id === id);
    pendingDeleteListId = id;
    document.querySelector("#delete-list-message").textContent =
      `"${list ? list.name : "This list"}" and its reminders will no longer appear in the sidebar.`;
    deleteListModal.hidden = false;
    return;
  }

  const listButton = event.target.closest(".list-main");
  if (!listButton) return;
  activeFilter = listButton.dataset.list;
  document.querySelectorAll(".tab").forEach((tab) => tab.classList.remove("active"));
  render();
});

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timeout);
  showToast.timeout = setTimeout(() => toast.classList.remove("show"), 2200);
}

list.addEventListener("click", (event) => {
  const item = event.target.closest(".reminder-item");
  if (!item) return;
  const id = Number(item.dataset.id);
  if (event.target.closest(".check")) {
    const reminder = reminders.find((entry) => entry.id === id);
    toggleReminder(reminder);
    return;
  }
  if (event.target.closest(".edit-reminder")) {
    openEditReminderModal(id);
    return;
  }
  if (event.target.closest(".email-reminder")) {
    emailReminderNow(id);
    return;
  }
  if (event.target.closest(".delete-reminder")) {
    deleteReminder(id);
  }
});

async function emailReminderNow(id) {
  if (!Number.isInteger(id) || id <= 0) return;
  const result = await apiRequest(`/api/reminders/${id}/send-email`, "POST");
  if (result && result.sent) {
    const reminder = reminders.find((entry) => entry.id === id);
    if (reminder) {
      reminder.emailNotified = true;
      render();
    }
    showToast(`Reminder emailed to ${result.to}`);
  }
}

async function toggleReminder(reminder) {
  if (!reminder) return;
  const previousCompleted = reminder.completed;
  const completed = !previousCompleted;
  reminder.completed = completed;
  render();

  const today = getLocalDateKey(new Date());
  const remainingToday = reminders.filter((r) => !r.completed && normalizeDate(r.date) <= today).length;
  if (completed) {
    if (remainingToday === 0 && normalizeDate(reminder.date) <= today) {
      showToast("All caught up for today! Enjoy your day.");
    } else {
      showToast(completionToasts[completionToastIndex % completionToasts.length]);
      completionToastIndex += 1;
    }
  } else {
    showToast("Reminder restored");
  }

  if (reminder.id < 0 && pendingCreates.has(reminder.id)) {
    await pendingCreates.get(reminder.id);
    return;
  }

  pendingMutations += 1;
  try {
    const saved = await apiRequest(
      `/api/reminders/${reminder.id}`,
      "PATCH",
      { completed },
      { silentError: true }
    );
    if (!saved) {
      reminder.completed = previousCompleted;
      render();
      showToast("Couldn't update reminder — change reverted");
      return;
    }
    Object.assign(reminder, saved);
    render();
  } finally {
    pendingMutations = Math.max(0, pendingMutations - 1);
  }
}

async function deleteReminder(id) {
  const index = reminders.findIndex((reminder) => reminder.id === id);
  if (index === -1) return;
  const removed = reminders[index];
  reminders.splice(index, 1);
  render();
  showToast("Reminder cleared");

  if (id < 0 && pendingCreates.has(id)) {
    return;
  }

  const deleted = await apiRequest(
    `/api/reminders/${id}`,
    "DELETE",
    undefined,
    { silentError: true }
  );
  if (!deleted) {
    reminders.splice(Math.min(index, reminders.length), 0, removed);
    render();
    showToast("Couldn't delete reminder — restored");
  }
}

function isValidEmail(email) {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf("@")) return false;
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (local.length > 64 || domain.length > 253) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (!/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
    if (!/^[a-zA-Z0-9-]+$/.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  return /^[a-zA-Z]{2,24}$/.test(tld);
}

async function apiRequest(url, method = "GET", body, options = {}) {
  apiRequest.lastError = "";
  try {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (activeSession && activeSession.token) {
      headers.Authorization = `Bearer ${activeSession.token}`;
    }

    const response = await fetch(url, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      if (response.status === 401 && !url.startsWith("/api/auth/")) {
        clearClientSession("Session expired — please sign in again.");
        return null;
      }
      throw new Error(result.error || "Request failed");
    }
    return response.status === 204 ? true : response.json();
  } catch (error) {
    apiRequest.lastError = error.message;
    if (!options.silentError) showToast(error.message);
    return null;
  }
}

document.querySelector("#main-tabs").addEventListener("click", (event) => {
  const tab = event.target.closest(".tab");
  if (!tab) return;
  document.querySelectorAll(".tab").forEach((entry) => entry.classList.remove("active"));
  tab.classList.add("active");
  activeFilter = tab.dataset.filter;
  render();
});

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach((entry) => entry.classList.remove("active"));
    item.classList.add("active");
    activeView = item.dataset.view;
    document.querySelector("#page-title").textContent = capitalize(activeView);
    render();
  });
});

document.querySelector("#search-button").addEventListener("click", () => {
  const wrap = document.querySelector("#search-wrap");
  wrap.classList.toggle("open");
  if (wrap.classList.contains("open")) document.querySelector("#search-input").focus();
});

document.querySelector("#search-input").addEventListener("input", render);

const reminderError = document.querySelector("#reminder-error");

function to24Hour(hour12, period) {
  if (period === "AM") return hour12 === 12 ? 0 : hour12;
  return hour12 === 12 ? 12 : hour12 + 12;
}

function getDateTimeBounds() {
  const now = new Date();
  const todayKey = getLocalDateKey(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const minSlotToday = nowMinutes;
  let minDateKey = todayKey;
  if (minSlotToday >= 24 * 60) {
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    minDateKey = getLocalDateKey(tomorrow);
  }
  return { todayKey, nowMinutes, minSlotToday, minDateKey };
}

function applySlotToTimeInputs(totalMinutes) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMinutes));
  const hour24 = Math.floor(clamped / 60);
  const minute = clamped % 60;
  periodInput.value = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  hourInput.value = String(hour12);
  minuteInput.value = String(minute).padStart(2, "0");
}

function syncDateTimeConstraints({ showFeedback = false } = {}) {
  const { todayKey, minSlotToday, minDateKey } = getDateTimeBounds();
  dateInput.min = minDateKey;

  if (!dateInput.value || dateInput.value < minDateKey) {
    if (showFeedback && dateInput.value) {
      reminderError.textContent = "Past dates cannot be selected.";
    }
    dateInput.value = minDateKey;
  } else if (showFeedback) {
    reminderError.textContent = "";
  }

  const isToday = dateInput.value === todayKey;
  const periodOptions = Array.from(periodInput.options);
  for (const opt of periodOptions) {
    opt.disabled = isToday && opt.value === "AM" && minSlotToday > 11 * 60 + 59;
  }
  if (periodInput.selectedOptions[0] && periodInput.selectedOptions[0].disabled) {
    periodInput.value = "PM";
  }

  const currentPeriod = periodInput.value;
  const hourOptions = Array.from(hourInput.options);
  for (const opt of hourOptions) {
    const hour24 = to24Hour(Number(opt.value), currentPeriod);
    opt.disabled = isToday && hour24 * 60 + 59 < minSlotToday;
  }
  if (hourInput.selectedOptions[0] && hourInput.selectedOptions[0].disabled) {
    const enabledHours = hourOptions
      .filter((opt) => !opt.disabled)
      .sort((a, b) => to24Hour(Number(a.value), currentPeriod) - to24Hour(Number(b.value), currentPeriod));
    if (enabledHours[0]) hourInput.value = enabledHours[0].value;
  }

  const selectedHour24 = to24Hour(Number(hourInput.value), currentPeriod);
  const minuteOptions = Array.from(minuteInput.options);
  for (const opt of minuteOptions) {
    const slotMinutes = selectedHour24 * 60 + Number(opt.value);
    opt.disabled = isToday && slotMinutes < minSlotToday;
  }
  if (minuteInput.selectedOptions[0] && minuteInput.selectedOptions[0].disabled) {
    const firstEnabled = minuteOptions.find((opt) => !opt.disabled);
    if (firstEnabled) minuteInput.value = firstEnabled.value;
  }
}

function isSelectedDateTimeInPast() {
  const { todayKey, nowMinutes } = getDateTimeBounds();
  if (!dateInput.value || dateInput.value < todayKey) return true;
  if (dateInput.value > todayKey) return false;
  const slotMinutes = to24Hour(Number(hourInput.value), periodInput.value) * 60 + Number(minuteInput.value);
  return slotMinutes < nowMinutes;
}

dateInput.addEventListener("change", () => syncDateTimeConstraints({ showFeedback: true }));
periodInput.addEventListener("change", () => syncDateTimeConstraints({ showFeedback: true }));
hourInput.addEventListener("change", () => syncDateTimeConstraints({ showFeedback: true }));
minuteInput.addEventListener("change", () => {
  reminderError.textContent = "";
  syncDateTimeConstraints();
});

const modalEyebrow = modal.querySelector(".modal-header .eyebrow");
const modalTitleEl = modal.querySelector("#modal-title");
const modalSubmitButton = modal.querySelector(".submit-button");
const titleInput = document.querySelector("#reminder-title");
const messageInput = document.querySelector("#reminder-message");
const listSelect = document.querySelector("#reminder-list-select");

function parseDisplayTime(timeStr) {
  const match = typeof timeStr === "string" && timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return { hour: "9", minute: "00", period: "AM" };
  return {
    hour: String(Number(match[1])),
    minute: match[2],
    period: match[3].toUpperCase()
  };
}

function closeReminderModal() {
  modal.hidden = true;
  editingReminderId = null;
}

function openEditReminderModal(id) {
  const reminder = reminders.find((entry) => entry.id === id);
  if (!reminder) return;
  editingReminderId = id;
  reminderError.textContent = "";
  modalEyebrow.textContent = "Update reminder";
  modalTitleEl.textContent = "Edit your reminder";
  modalSubmitButton.textContent = "Save changes";

  titleInput.value = reminder.title;
  messageInput.value = reminder.message || "";
  const parsedTime = parseDisplayTime(reminder.time);
  const { minDateKey } = getDateTimeBounds();
  dateInput.min = minDateKey;
  dateInput.value = normalizeDate(reminder.date);
  hourInput.value = parsedTime.hour;
  minuteInput.value = parsedTime.minute;
  periodInput.value = parsedTime.period;
  syncDateTimeConstraints();

  if (Array.from(listSelect.options).some((opt) => opt.value === reminder.category)) {
    listSelect.value = reminder.category;
  }
  modal.hidden = false;
  titleInput.focus();
}

document.querySelector("#add-reminder").addEventListener("click", () => {
  editingReminderId = null;
  const { todayKey, minSlotToday, minDateKey } = getDateTimeBounds();
  reminderError.textContent = "";
  modalEyebrow.textContent = "Plan something good";
  modalTitleEl.textContent = "What's next on your list?";
  modalSubmitButton.textContent = "Create reminder";
  titleInput.value = "";
  messageInput.value = "";
  if (activeFilter !== "all" && Array.from(listSelect.options).some((opt) => opt.value === activeFilter)) {
    listSelect.value = activeFilter;
  } else if (listSelect.options[0]) {
    listSelect.value = listSelect.options[0].value;
  }
  dateInput.min = minDateKey;
  dateInput.value = minDateKey;
  if (minDateKey === todayKey) {
    applySlotToTimeInputs(minSlotToday);
  } else {
    hourInput.value = "9";
    minuteInput.value = "00";
    periodInput.value = "AM";
  }
  syncDateTimeConstraints();
  modal.hidden = false;
  titleInput.focus();
});

document.querySelector("#close-modal").addEventListener("click", closeReminderModal);
modal.addEventListener("click", (event) => {
  if (event.target === modal) closeReminderModal();
});

document.querySelector("#reminder-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  reminderError.textContent = "";
  const title = titleInput.value.trim();
  const message = messageInput.value.trim();
  if (!title) return;
  syncDateTimeConstraints();
  if (isSelectedDateTimeInPast()) {
    reminderError.textContent = "Please choose today or a future date and time.";
    syncDateTimeConstraints();
    return;
  }
  const hours = Number(hourInput.value);
  const minutes = minuteInput.value;
  const period = periodInput.value;
  const displayTime = `${hours}:${minutes} ${period}`;
  const category = listSelect.value;
  const date = dateInput.value;

  if (editingReminderId !== null) {
    const targetId = editingReminderId;
    const reminder = reminders.find((entry) => entry.id === targetId);
    if (!reminder) {
      closeReminderModal();
      return;
    }
    const previous = { ...reminder };
    const scheduleChanged = reminder.date !== date || reminder.time !== displayTime;
    reminder.title = title;
    reminder.message = message;
    reminder.category = category;
    reminder.time = displayTime;
    reminder.date = date;
    if (scheduleChanged) {
      reminder.emailNotified = false;
    }
    event.target.reset();
    closeReminderModal();
    render();
    showToast("Reminder updated");

    const updated = await apiRequest(
      `/api/reminders/${targetId}`,
      "PATCH",
      { title, message, category, time: displayTime, date },
      { silentError: true }
    );
    if (!updated) {
      Object.assign(reminder, previous);
      render();
      showToast(apiRequest.lastError || "Couldn't update reminder — change reverted");
      return;
    }
    Object.assign(reminder, updated);
    render();
    return;
  }

  const tempId = -(Date.now() + Math.floor(Math.random() * 1000));
  const optimisticReminder = {
    id: tempId,
    title,
    message,
    category,
    time: displayTime,
    date,
    completed: false,
    pending: true
  };

  reminders.unshift(optimisticReminder);
  event.target.reset();
  closeReminderModal();
  render();
  showToast("Added! You've got this.");

  const createPromise = apiRequest(
    "/api/reminders",
    "POST",
    { title, message, category, time: displayTime, date },
    { silentError: true }
  );
  pendingCreates.set(tempId, createPromise);

  const created = await createPromise;
  pendingCreates.delete(tempId);
  const index = reminders.findIndex((entry) => entry.id === tempId);

  if (!created) {
    if (index !== -1) {
      reminders.splice(index, 1);
      render();
    }
    showToast("Couldn't save reminder — change reverted");
    return null;
  }

  if (index === -1) {
    await apiRequest(`/api/reminders/${created.id}`, "DELETE", undefined, { silentError: true });
    return null;
  }

  const wantedCompleted = reminders[index].completed;
  reminders[index] = { ...created, completed: wantedCompleted, pending: false };
  render();

  if (wantedCompleted !== created.completed) {
    const synced = await apiRequest(
      `/api/reminders/${created.id}`,
      "PATCH",
      { completed: wantedCompleted },
      { silentError: true }
    );
    if (!synced) {
      reminders[index].completed = created.completed;
      render();
      showToast("Couldn't sync completion state — reverted");
    }
  }
  return reminders[index];
});

document.querySelector("#sort-button").addEventListener("click", () => {
  reminders.reverse();
  render();
  showToast("Reminders reordered");
});

const now = new Date();
document.querySelector("#date-label").textContent = now.toLocaleDateString("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric"
});

async function loadReminders({ silent = false } = {}) {
  const loaded = await apiRequest("/api/reminders", "GET", undefined, { silentError: silent });
  if (loaded) {
    reminders = loaded;
  }
  render();
}

setInterval(() => {
  if (
    activeSession &&
    document.visibilityState === "visible" &&
    pendingCreates.size === 0 &&
    pendingMutations === 0
  ) {
    loadReminders({ silent: true });
  }
}, 30000);

const loginPage = document.querySelector("#login-page");
const loginForm = document.querySelector("#login-form");
const loginEmail = document.querySelector("#login-email");
const loginPassword = document.querySelector("#login-password");
const loginError = document.querySelector("#login-error");

function clearClientSession(message) {
  activeSession = null;
  activeUserName = "";
  reminders = [];
  pendingCreates.clear();
  lists = defaultLists.map((item) => ({ ...item }));
  sessionStorage.removeItem("remindly-session");
  render();
  loginPage.classList.remove("hidden");
  loginEmail.value = "";
  loginPassword.value = "";
  loginError.textContent = message || "";
  loginEmail.focus();
}

function showLoggedInUser(session) {
  if (!session || !session.token) {
    sessionStorage.removeItem("remindly-session");
    return;
  }
  activeSession = session;
  activeUserName = session.name || "Jordan Davis";
  activeFilter = "all";
  activeView = "today";
  document.querySelector("#page-title").textContent = "Today";
  document.querySelectorAll(".nav-item").forEach((entry) => {
    entry.classList.toggle("active", entry.dataset.view === "today");
  });
  loadListsForUser(session.email);
  reminders = [];
  render();
  loginPage.classList.add("hidden");
  const profileName = document.querySelector(".profile-copy strong");
  const profileEmail = document.querySelector(".profile-copy small");
  const avatar = document.querySelector(".avatar");
  profileName.textContent = activeUserName;
  profileEmail.textContent = session.email;
  avatar.textContent = (session.name || session.email)
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  loadReminders();
}

const savedSession = sessionStorage.getItem("remindly-session");
if (savedSession) {
  try {
    showLoggedInUser(JSON.parse(savedSession));
  } catch {
    sessionStorage.removeItem("remindly-session");
  }
}

document.querySelector("#toggle-password").addEventListener("click", (event) => {
  const showing = loginPassword.type === "text";
  loginPassword.type = showing ? "password" : "text";
  event.currentTarget.textContent = showing ? "Show" : "Hide";
  event.currentTarget.setAttribute("aria-label", showing ? "Show password" : "Hide password");
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.textContent = "";
  const identifier = loginEmail.value.trim();
  if (!identifier || (identifier.includes("@") && !isValidEmail(identifier))) {
    loginError.textContent = identifier.includes("@")
      ? "Enter a valid email address."
      : "Enter your email address or username.";
    loginEmail.focus();
    return;
  }
  if (loginPassword.value.length < 6) {
    loginError.textContent = "Password must be at least 6 characters.";
    loginPassword.focus();
    return;
  }

  const session = await apiRequest(
    "/api/auth/login",
    "POST",
    { email: identifier, password: loginPassword.value },
    { silentError: true }
  );
  if (!session) {
    loginError.textContent = apiRequest.lastError || "Invalid email/username or password.";
    return;
  }
  sessionStorage.setItem("remindly-session", JSON.stringify(session));
  loginPassword.value = "";
  showLoggedInUser(session);
});

const signupForm = document.querySelector("#signup-form");
const signupError = document.querySelector("#signup-error");
const signupEmailInput = document.querySelector("#signup-email");
const signupEmailStatus = document.querySelector("#signup-email-status");
const signupPasswordInput = document.querySelector("#signup-password");
const signupPasswordRules = document.querySelector("#signup-password-rules");
const signupVerificationWrap = document.querySelector("#signup-verification-wrap");
const signupCodeInput = document.querySelector("#signup-code");
const signupCodeStatus = document.querySelector("#signup-code-status");
const sendCodeButton = document.querySelector("#send-verification-code");
const verifyCodeButton = document.querySelector("#verify-code-button");
let signupEmailTouched = false;
let emailCheckTimer = null;
let emailCheckSeq = 0;
let verificationSentForEmail = "";
let verifiedEmail = "";
let lastEmailCheck = { email: "", valid: false, exists: false, smtpConfigured: false, message: "" };

apiRequest("/api/health", "GET", undefined, { silentError: true }).then((health) => {
  if (health && typeof health.smtpConfigured === "boolean") {
    smtpConfigured = health.smtpConfigured;
  }
});

function setSignupEmailStatus(text, tone) {
  signupEmailStatus.textContent = text;
  signupEmailStatus.className = tone ? `field-status ${tone}` : "field-status";
}

function setSignupCodeStatus(text, tone) {
  signupCodeStatus.textContent = text;
  signupCodeStatus.className = tone ? `field-status ${tone}` : "field-status";
}

function resetVerificationUi() {
  verificationSentForEmail = "";
  verifiedEmail = "";
  signupCodeInput.value = "";
  signupCodeInput.disabled = false;
  sendCodeButton.hidden = false;
  sendCodeButton.disabled = false;
  sendCodeButton.textContent = "Send code";
  verifyCodeButton.hidden = true;
  verifyCodeButton.disabled = false;
  verifyCodeButton.textContent = "Verify";
  verifyCodeButton.classList.remove("verified");
  setSignupCodeStatus("", "");
}

function updateVerificationVisibility(available) {
  signupVerificationWrap.hidden = !(smtpConfigured && available);
}

async function checkSignupEmailAvailability(email) {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !isValidEmail(normalized)) {
    updateVerificationVisibility(false);
    return false;
  }

  if (lastEmailCheck.email === normalized) {
    const ok = Boolean(lastEmailCheck.valid && !lastEmailCheck.exists);
    setSignupEmailStatus(lastEmailCheck.message, ok ? "valid" : "invalid");
    updateVerificationVisibility(ok);
    return ok;
  }

  const seq = ++emailCheckSeq;
  setSignupEmailStatus("Checking email...", "");
  const result = await apiRequest(
    "/api/auth/check-email",
    "POST",
    { email: normalized },
    { silentError: true }
  );
  if (seq !== emailCheckSeq || signupEmailInput.value.trim().toLowerCase() !== normalized) {
    return false;
  }
  if (!result) {
    setSignupEmailStatus("Valid email address", "valid");
    updateVerificationVisibility(true);
    return true;
  }

  if (typeof result.smtpConfigured === "boolean") {
    smtpConfigured = result.smtpConfigured;
  }
  lastEmailCheck = { email: normalized, ...result };
  const ok = Boolean(result.valid && !result.exists);
  setSignupEmailStatus(result.message || (ok ? "Email is available" : "Invalid email"), ok ? "valid" : "invalid");
  updateVerificationVisibility(ok);
  return ok;
}

function updateSignupEmailStatus({ checkServer = false } = {}) {
  const email = signupEmailInput.value.trim();
  if (!email) {
    setSignupEmailStatus("", "");
    lastEmailCheck = { email: "", valid: false, exists: false, smtpConfigured, message: "" };
    updateVerificationVisibility(false);
    return false;
  }
  if (!isValidEmail(email)) {
    setSignupEmailStatus("Enter a valid email address (e.g. name@domain.com)", "invalid");
    updateVerificationVisibility(false);
    return false;
  }
  if (checkServer) {
    checkSignupEmailAvailability(email);
  }
  return true;
}

async function requestVerificationCode() {
  const name = document.querySelector("#signup-name").value.trim();
  const email = signupEmailInput.value.trim().toLowerCase();
  if (!updateSignupEmailStatus()) {
    signupError.textContent = "Enter a valid email address.";
    signupEmailInput.focus();
    return false;
  }
  const available = await checkSignupEmailAvailability(email);
  if (!available) {
    signupError.textContent = lastEmailCheck.message || "Enter a valid, available email address.";
    signupEmailInput.focus();
    return false;
  }
  sendCodeButton.disabled = true;
  sendCodeButton.textContent = "Sending...";
  signupError.textContent = "";
  const sent = await apiRequest(
    "/api/auth/send-verification",
    "POST",
    { name, email },
    { silentError: true }
  );
  sendCodeButton.disabled = false;
  if (!sent) {
    sendCodeButton.textContent = verificationSentForEmail === email ? "Resend" : "Send code";
    signupError.textContent = apiRequest.lastError || "Could not send verification email.";
    return false;
  }
  verificationSentForEmail = email;
  verifiedEmail = "";
  signupCodeInput.disabled = false;
  sendCodeButton.textContent = "Resend";
  verifyCodeButton.hidden = false;
  verifyCodeButton.disabled = false;
  verifyCodeButton.textContent = "Verify";
  verifyCodeButton.classList.remove("verified");
  setSignupEmailStatus(sent.message || `Verification code sent to ${email}`, "valid");
  setSignupCodeStatus("Enter the 6-digit code and click Verify.", "");
  signupCodeInput.focus();
  return true;
}

async function verifyOtpCode() {
  const email = signupEmailInput.value.trim().toLowerCase();
  const code = signupCodeInput.value.trim();
  signupError.textContent = "";
  if (!/^\d{6}$/.test(code)) {
    setSignupCodeStatus("Enter the 6-digit verification code from your email.", "invalid");
    signupCodeInput.focus();
    return false;
  }
  verifyCodeButton.disabled = true;
  verifyCodeButton.textContent = "Verifying...";
  const result = await apiRequest(
    "/api/auth/verify-code",
    "POST",
    { email, code },
    { silentError: true }
  );
  if (!result || !result.verified) {
    verifyCodeButton.disabled = false;
    verifyCodeButton.textContent = "Verify";
    verifiedEmail = "";
    const errMsg = apiRequest.lastError || "Invalid verification code.";
    setSignupCodeStatus(errMsg, "invalid");
    signupCodeInput.focus();
    return false;
  }
  verifiedEmail = email;
  verifyCodeButton.textContent = "Verified";
  verifyCodeButton.classList.add("verified");
  sendCodeButton.hidden = true;
  signupCodeInput.disabled = true;
  setSignupCodeStatus("OTP verified! You can now create your account.", "valid");
  return true;
}

sendCodeButton.addEventListener("click", () => {
  requestVerificationCode();
});

verifyCodeButton.addEventListener("click", () => {
  verifyOtpCode();
});

signupCodeInput.addEventListener("input", () => {
  const digitsOnly = signupCodeInput.value.replace(/\D+/g, "").slice(0, 6);
  if (signupCodeInput.value !== digitsOnly) {
    signupCodeInput.value = digitsOnly;
  }
  signupError.textContent = "";
  if (verifiedEmail !== signupEmailInput.value.trim().toLowerCase()) {
    setSignupCodeStatus("", "");
  }
});

signupEmailInput.addEventListener("blur", () => {
  signupEmailTouched = true;
  clearTimeout(emailCheckTimer);
  updateSignupEmailStatus({ checkServer: true });
});

signupEmailInput.addEventListener("input", () => {
  clearTimeout(emailCheckTimer);
  signupError.textContent = "";
  const email = signupEmailInput.value.trim().toLowerCase();
  if ((verificationSentForEmail && verificationSentForEmail !== email) || (verifiedEmail && verifiedEmail !== email)) {
    resetVerificationUi();
  }
  if (!email) {
    setSignupEmailStatus("", "");
    updateVerificationVisibility(false);
    return;
  }
  if (!isValidEmail(email)) {
    updateVerificationVisibility(false);
    if (signupEmailTouched) {
      setSignupEmailStatus("Enter a valid email address (e.g. name@domain.com)", "invalid");
    }
    return;
  }
  signupEmailTouched = true;
  emailCheckTimer = setTimeout(() => {
    updateSignupEmailStatus({ checkServer: true });
  }, 350);
});

function getPasswordRuleChecks(password) {
  return {
    length: password.length >= 6,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
    special: /[^A-Za-z0-9\s]/.test(password)
  };
}

function getSignupPasswordError(password) {
  const checks = getPasswordRuleChecks(password);
  const missing = [];
  if (!checks.length) missing.push("at least 6 characters");
  if (!checks.upper) missing.push("1 uppercase letter");
  if (!checks.lower) missing.push("1 lowercase letter");
  if (!checks.number) missing.push("1 number");
  if (!checks.special) missing.push("1 special character");
  return missing.length ? `Password must include ${missing.join(", ")}.` : "";
}

function updatePasswordRulesFor(password, rulesList, { highlightMissing = false } = {}) {
  const checks = getPasswordRuleChecks(password);
  const showMissing = highlightMissing || password.length > 0;
  for (const li of rulesList.querySelectorAll("li[data-rule]")) {
    const met = Boolean(checks[li.dataset.rule]);
    li.classList.toggle("met", met);
    li.classList.toggle("missing", !met && showMissing);
  }
}

function updateSignupPasswordRules({ highlightMissing = false } = {}) {
  updatePasswordRulesFor(signupPasswordInput.value, signupPasswordRules, { highlightMissing });
}

signupPasswordInput.addEventListener("input", () => {
  signupError.textContent = "";
  updateSignupPasswordRules();
});

document.querySelector("#show-signup").addEventListener("click", () => {
  clearTimeout(emailCheckTimer);
  emailCheckSeq += 1;
  loginForm.hidden = true;
  document.querySelector(".account-prompt").hidden = true;
  signupForm.hidden = false;
  signupEmailTouched = false;
  resetVerificationUi();
  lastEmailCheck = { email: "", valid: false, exists: false, smtpConfigured, message: "" };
  updateVerificationVisibility(false);
  setSignupEmailStatus("", "");
  signupPasswordInput.value = "";
  updateSignupPasswordRules();
  signupError.textContent = "";
  document.querySelector(".login-card .eyebrow").textContent = "Create your account";
  document.querySelector(".login-card h1").textContent = "Sign up for Remindly";
  document.querySelector("#signup-name").focus();
});

document.querySelector("#show-signin").addEventListener("click", () => {
  clearTimeout(emailCheckTimer);
  emailCheckSeq += 1;
  signupForm.hidden = true;
  loginForm.hidden = false;
  document.querySelector(".account-prompt").hidden = false;
  document.querySelector(".login-card .eyebrow").textContent = "A calmer, brighter day";
  document.querySelector(".login-card h1").textContent = "Sign in to your space";
  signupError.textContent = "";
  setSignupEmailStatus("", "");
  signupPasswordInput.value = "";
  updateSignupPasswordRules();
  resetVerificationUi();
  updateVerificationVisibility(false);
  loginEmail.focus();
});

document.querySelector("#toggle-signup-password").addEventListener("click", (event) => {
  const showing = signupPasswordInput.type === "text";
  signupPasswordInput.type = showing ? "password" : "text";
  event.currentTarget.textContent = showing ? "Show" : "Hide";
  event.currentTarget.setAttribute("aria-label", showing ? "Show password" : "Hide password");
});

signupForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  signupError.textContent = "";
  const name = document.querySelector("#signup-name").value.trim();
  const email = signupEmailInput.value.trim();
  const password = signupPasswordInput.value;
  if (name.length < 2) {
    signupError.textContent = "Enter your full name.";
    return;
  }
  signupEmailTouched = true;
  if (!updateSignupEmailStatus()) {
    signupError.textContent = "Enter a valid email address.";
    signupEmailInput.focus();
    return;
  }
  const available = await checkSignupEmailAvailability(email);
  if (!available) {
    signupError.textContent = lastEmailCheck.message || "Enter a valid, available email address.";
    signupEmailInput.focus();
    return;
  }
  const passwordError = getSignupPasswordError(password);
  if (passwordError) {
    updateSignupPasswordRules({ highlightMissing: true });
    signupError.textContent = passwordError;
    signupPasswordInput.focus();
    return;
  }

  const verificationCode = signupCodeInput.value.trim();
  if (smtpConfigured) {
    const normalizedEmail = email.toLowerCase();
    if (verificationSentForEmail !== normalizedEmail) {
      await requestVerificationCode();
      return;
    }
    if (verifiedEmail !== normalizedEmail) {
      signupError.textContent = "Enter the 6-digit OTP and click Verify first.";
      signupCodeInput.focus();
      return;
    }
  }

  const created = await apiRequest(
    "/api/auth/signup",
    "POST",
    { name, email, password, verificationCode },
    { silentError: true }
  );
  if (!created) {
    const msg = apiRequest.lastError || "Could not create account.";
    signupError.textContent = msg;
    if (msg.toLowerCase().includes("email")) {
      setSignupEmailStatus(msg, "invalid");
      signupEmailInput.focus();
    }
    return;
  }
  sessionStorage.setItem("remindly-session", JSON.stringify(created));
  document.querySelector("#signup-password").value = "";
  resetVerificationUi();
  showLoggedInUser(created);
});

const profileButton = document.querySelector("#profile-button");
const profileMenu = document.querySelector("#profile-menu");

function closeProfileMenu() {
  profileMenu.hidden = true;
  profileButton.setAttribute("aria-expanded", "false");
}

profileButton.addEventListener("click", (event) => {
  event.stopPropagation();
  const nextOpen = profileMenu.hidden;
  profileMenu.hidden = !nextOpen;
  profileButton.setAttribute("aria-expanded", String(nextOpen));
});

document.addEventListener("click", (event) => {
  if (!profileMenu.hidden && !event.target.closest(".sidebar-footer")) {
    closeProfileMenu();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !profileMenu.hidden) {
    closeProfileMenu();
    profileButton.focus();
  }
});

const forgotForm = document.querySelector("#forgot-form");
const forgotEmailInput = document.querySelector("#forgot-email");
const forgotEmailStatus = document.querySelector("#forgot-email-status");
const forgotOtpWrap = document.querySelector("#forgot-otp-wrap");
const forgotCodeInput = document.querySelector("#forgot-code");
const forgotCodeStatus = document.querySelector("#forgot-code-status");
const sendResetCodeButton = document.querySelector("#send-reset-code");
const verifyResetCodeButton = document.querySelector("#verify-reset-code");
const forgotPasswordWrap = document.querySelector("#forgot-password-wrap");
const forgotNewPasswordInput = document.querySelector("#forgot-new-password");
const forgotConfirmPasswordInput = document.querySelector("#forgot-confirm-password");
const forgotPasswordRules = document.querySelector("#forgot-password-rules");
const forgotError = document.querySelector("#forgot-error");
let lockedResetIdentifier = "";
let resetOtpSentForEmail = "";
let resetOtpVerifiedForEmail = "";

function setStatusEl(el, text, tone) {
  el.textContent = text;
  el.className = tone ? `field-status ${tone}` : "field-status";
}

function resetForgotPasswordUi() {
  lockedResetIdentifier = "";
  resetOtpSentForEmail = "";
  resetOtpVerifiedForEmail = "";
  forgotEmailInput.disabled = true;
  forgotEmailInput.readOnly = true;
  forgotEmailInput.value = "";
  sendResetCodeButton.hidden = false;
  sendResetCodeButton.disabled = false;
  sendResetCodeButton.textContent = "Send OTP";
  forgotOtpWrap.hidden = true;
  forgotCodeInput.value = "";
  forgotCodeInput.disabled = false;
  verifyResetCodeButton.disabled = false;
  verifyResetCodeButton.textContent = "Verify";
  verifyResetCodeButton.classList.remove("verified");
  forgotPasswordWrap.hidden = true;
  forgotNewPasswordInput.value = "";
  forgotConfirmPasswordInput.value = "";
  updatePasswordRulesFor("", forgotPasswordRules);
  setStatusEl(forgotEmailStatus, "", "");
  setStatusEl(forgotCodeStatus, "", "");
  forgotError.textContent = "";
}

function bindPasswordToggle(buttonSelector, inputEl) {
  document.querySelector(buttonSelector).addEventListener("click", (event) => {
    const showing = inputEl.type === "text";
    inputEl.type = showing ? "password" : "text";
    event.currentTarget.textContent = showing ? "Show" : "Hide";
    event.currentTarget.setAttribute("aria-label", showing ? "Show password" : "Hide password");
  });
}

bindPasswordToggle("#toggle-forgot-password", forgotNewPasswordInput);
bindPasswordToggle("#toggle-forgot-confirm-password", forgotConfirmPasswordInput);

forgotNewPasswordInput.addEventListener("input", () => {
  forgotError.textContent = "";
  updatePasswordRulesFor(forgotNewPasswordInput.value, forgotPasswordRules);
});

forgotConfirmPasswordInput.addEventListener("input", () => {
  forgotError.textContent = "";
});

forgotCodeInput.addEventListener("input", () => {
  const digitsOnly = forgotCodeInput.value.replace(/\D+/g, "").slice(0, 6);
  if (forgotCodeInput.value !== digitsOnly) {
    forgotCodeInput.value = digitsOnly;
  }
  forgotError.textContent = "";
  if (resetOtpVerifiedForEmail !== forgotEmailInput.value.trim().toLowerCase()) {
    setStatusEl(forgotCodeStatus, "", "");
  }
});

forgotEmailInput.addEventListener("input", () => {
  forgotEmailInput.value = resetOtpVerifiedForEmail || resetOtpSentForEmail || lockedResetIdentifier;
});

document.querySelector("#show-forgot-password").addEventListener("click", () => {
  const typed = loginEmail.value.trim();
  loginError.textContent = "";
  if (!typed || (typed.includes("@") && !isValidEmail(typed))) {
    loginError.textContent = typed.includes("@")
      ? "Enter a valid email address first to reset your password."
      : "Enter your email address or username first to reset your password.";
    loginEmail.focus();
    return;
  }

  loginForm.hidden = true;
  signupForm.hidden = true;
  document.querySelector(".account-prompt").hidden = true;
  resetForgotPasswordUi();
  lockedResetIdentifier = typed;
  forgotEmailInput.value = lockedResetIdentifier;
  forgotEmailInput.disabled = true;
  forgotEmailInput.readOnly = true;
  forgotForm.hidden = false;
  document.querySelector(".login-card .eyebrow").textContent = "Account recovery";
  document.querySelector(".login-card h1").textContent = "Reset your password";
  sendResetCodeButton.focus();
});

document.querySelector("#back-to-signin").addEventListener("click", () => {
  forgotForm.hidden = true;
  loginForm.hidden = false;
  document.querySelector(".account-prompt").hidden = false;
  document.querySelector(".login-card .eyebrow").textContent = "A calmer, brighter day";
  document.querySelector(".login-card h1").textContent = "Sign in to your space";
  resetForgotPasswordUi();
  loginError.textContent = "";
  loginEmail.focus();
});

sendResetCodeButton.addEventListener("click", async () => {
  const identifier = resetOtpSentForEmail || lockedResetIdentifier;
  forgotError.textContent = "";
  if (!identifier) {
    setStatusEl(forgotEmailStatus, "Return to Sign in and enter your email or username first.", "invalid");
    return;
  }
  sendResetCodeButton.disabled = true;
  sendResetCodeButton.textContent = "Sending...";
  const sent = await apiRequest(
    "/api/auth/forgot-password/send-code",
    "POST",
    { email: identifier },
    { silentError: true }
  );
  sendResetCodeButton.disabled = false;
  if (!sent) {
    sendResetCodeButton.textContent = resetOtpSentForEmail ? "Resend" : "Send OTP";
    const errMsg = apiRequest.lastError || "Could not send reset OTP.";
    setStatusEl(forgotEmailStatus, errMsg, "invalid");
    return;
  }
  const resolvedEmail = (sent.email || identifier).toLowerCase();
  resetOtpSentForEmail = resolvedEmail;
  resetOtpVerifiedForEmail = "";
  forgotEmailInput.value = resolvedEmail;
  forgotEmailInput.disabled = true;
  forgotEmailInput.readOnly = true;
  sendResetCodeButton.textContent = "Resend";
  forgotOtpWrap.hidden = false;
  forgotCodeInput.disabled = false;
  forgotCodeInput.value = "";
  verifyResetCodeButton.disabled = false;
  verifyResetCodeButton.textContent = "Verify";
  verifyResetCodeButton.classList.remove("verified");
  forgotPasswordWrap.hidden = true;
  setStatusEl(forgotEmailStatus, sent.message || `OTP sent to ${resolvedEmail}`, "valid");
  setStatusEl(forgotCodeStatus, "Enter the 6-digit OTP and click Verify.", "");
  forgotCodeInput.focus();
});

verifyResetCodeButton.addEventListener("click", async () => {
  if (!resetOtpSentForEmail) {
    setStatusEl(forgotCodeStatus, "Send an OTP to your email first.", "invalid");
    return;
  }
  const email = resetOtpSentForEmail;
  forgotEmailInput.value = email;
  const code = forgotCodeInput.value.trim();
  forgotError.textContent = "";
  if (!/^\d{6}$/.test(code)) {
    setStatusEl(forgotCodeStatus, "Enter the 6-digit OTP sent to your email.", "invalid");
    forgotCodeInput.focus();
    return;
  }
  verifyResetCodeButton.disabled = true;
  verifyResetCodeButton.textContent = "Verifying...";
  const result = await apiRequest(
    "/api/auth/forgot-password/verify-code",
    "POST",
    { email, code },
    { silentError: true }
  );
  if (!result || !result.verified) {
    verifyResetCodeButton.disabled = false;
    verifyResetCodeButton.textContent = "Verify";
    resetOtpVerifiedForEmail = "";
    setStatusEl(forgotCodeStatus, apiRequest.lastError || "Invalid OTP code.", "invalid");
    forgotCodeInput.focus();
    return;
  }
  resetOtpVerifiedForEmail = email;
  verifyResetCodeButton.textContent = "Verified";
  verifyResetCodeButton.classList.add("verified");
  sendResetCodeButton.hidden = true;
  forgotEmailInput.disabled = true;
  forgotEmailInput.readOnly = true;
  forgotCodeInput.disabled = true;
  forgotPasswordWrap.hidden = false;
  setStatusEl(forgotCodeStatus, "OTP verified! Enter your new password below.", "valid");
  forgotNewPasswordInput.focus();
});

forgotForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  forgotError.textContent = "";
  if (!resetOtpVerifiedForEmail) {
    forgotError.textContent = "Verify the OTP sent to your email first.";
    return;
  }
  const email = resetOtpVerifiedForEmail;
  forgotEmailInput.value = email;
  const code = forgotCodeInput.value.trim();
  const newPassword = forgotNewPasswordInput.value;
  const passwordError = getSignupPasswordError(newPassword);
  if (passwordError) {
    updatePasswordRulesFor(newPassword, forgotPasswordRules, { highlightMissing: true });
    forgotError.textContent = passwordError;
    forgotNewPasswordInput.focus();
    return;
  }
  if (newPassword !== forgotConfirmPasswordInput.value) {
    forgotError.textContent = "Passwords do not match.";
    forgotConfirmPasswordInput.focus();
    return;
  }

  const res = await apiRequest(
    "/api/auth/forgot-password/reset",
    "POST",
    { email, code, newPassword },
    { silentError: true }
  );
  if (!res || !res.reset) {
    forgotError.textContent = apiRequest.lastError || "Could not update password.";
    return;
  }

  forgotForm.hidden = true;
  loginForm.hidden = false;
  document.querySelector(".account-prompt").hidden = false;
  document.querySelector(".login-card .eyebrow").textContent = "A calmer, brighter day";
  document.querySelector(".login-card h1").textContent = "Sign in to your space";
  resetForgotPasswordUi();
  loginEmail.value = email;
  loginPassword.value = "";
  loginError.textContent = "";
  showToast("Password updated! Sign in with your new password.");
  loginPassword.focus();
});

document.querySelector("#logout-button").addEventListener("click", () => {
  closeProfileMenu();
  if (activeSession && activeSession.token) {
    apiRequest("/api/auth/logout", "POST", undefined, { silentError: true });
  }
  clearClientSession("");
});

