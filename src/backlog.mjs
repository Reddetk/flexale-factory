const STATUSES = ["new", "refining", "ready", "in_sprint", "done"];
export const BACKLOG_TYPES = ["story", "change_request", "bug", "task", "spike", "tech_debt"];
export const STORY_POINT_SCALE = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
export const POINTS_REQUIRED_STATUSES = ["in_sprint", "done"];

export function isValidStoryPoints(v) {
  return typeof v === "number" && STORY_POINT_SCALE.includes(v);
}

export function scoreItem(item) {
  const p = item.priority;
  if (!p || typeof p !== "object") throw new Error("нет priority");
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  if (p.method === "wsjf") {
    if (!num(p.costOfDelay) || p.costOfDelay <= 0 || !num(p.jobSize) || p.jobSize <= 0) {
      throw new Error("WSJF требует costOfDelay>0 и jobSize>0");
    }
    return Number((p.costOfDelay / p.jobSize).toFixed(4));
  }
  if (p.method === "rice") {
    for (const k of ["reach", "impact", "confidence", "effort"]) {
      if (!num(p[k]) || p[k] <= 0) throw new Error(`RICE требует ${k}>0`);
    }
    return Number(((p.reach * p.impact * p.confidence) / p.effort).toFixed(4));
  }
  throw new Error(`неизвестный метод приоритета ${p.method}`);
}

export function validateBacklog(backlog, epicsCfg, workplacesCfg, changeRequestsCfg = {}) {
  const errors = [];
  const stories = new Map();
  for (const e of epicsCfg.epics || []) for (const s of e.stories || []) stories.set(s.id, { ...s, epicId: e.id });
  const crs = new Map((changeRequestsCfg.requests || []).map((r) => [r.id, r]));
  const positions = new Set((workplacesCfg.positions || []).map((p) => p.id));
  const slots = new Map();
  for (const p of workplacesCfg.positions || []) for (const s of p.specializations || []) slots.set(`${p.id}-${s}`, p.id);

  const items = backlog.items || [];
  const ids = new Set();
  const orders = new Set();
  const storyRefs = new Set();
  const ticketRefs = new Set();
  const crRefs = new Set();

  for (const it of items) {
    const id = it.id || "<без id>";
    if (!it.id || !/^PB-\d{3}$/.test(it.id)) errors.push(`${id}: id должен быть PB-NNN`);
    else if (ids.has(it.id)) errors.push(`${id}: дубль id`);
    else ids.add(it.id);
    if (!Number.isInteger(it.order) || it.order < 1) errors.push(`${id}: order должен быть целым ≥1`);
    else if (orders.has(it.order)) errors.push(`${id}: дубль order ${it.order}`);
    else orders.add(it.order);
    if (!BACKLOG_TYPES.includes(it.type)) errors.push(`${id}: type ${it.type} (нужно ${BACKLOG_TYPES.join("|")})`);
    if (!it.title) errors.push(`${id}: нет title`);
    if (!STATUSES.includes(it.status)) errors.push(`${id}: status ${it.status}`);
    if (it.points !== undefined && !isValidStoryPoints(it.points)) {
      errors.push(`${id}: points ${it.points} должен быть из шкалы story points ${STORY_POINT_SCALE.join("/")}`);
    }
    if (POINTS_REQUIRED_STATUSES.includes(it.status) && !isValidStoryPoints(it.points)) {
      errors.push(`${id}: status ${it.status} требует points (story points из ${STORY_POINT_SCALE.join("/")})`);
    }
    try {
      scoreItem(it);
    } catch (e) {
      errors.push(`${id}: ${e.message}`);
    }
    if (!it.role || !positions.has(it.role)) errors.push(`${id}: role ${it.role} не найдена`);
    if (!it.area || !slots.has(it.area)) errors.push(`${id}: area ${it.area} не найден`);
    else if (it.role && slots.get(it.area) !== it.role) errors.push(`${id}: area ${it.area} не принадлежит ${it.role}`);
    if (it.story) {
      if (!stories.has(it.story)) errors.push(`${id}: story ${it.story} не найдена в эпик-матрице`);
      else {
        if (storyRefs.has(it.story)) errors.push(`${id}: story ${it.story} уже есть в бэклоге`);
        storyRefs.add(it.story);
        if (it.epic && stories.get(it.story).epicId !== it.epic) errors.push(`${id}: story ${it.story} из ${stories.get(it.story).epicId}, а не ${it.epic}`);
      }
    }
    if (it.type === "story" && !it.story) errors.push(`${id}: story-элемент обязан ссылаться на story из эпик-матрицы`);
    if (it.type === "change_request") {
      if (!it.changeRequest) errors.push(`${id}: change_request обязан ссылаться на CR-NNN из change-requests.json`);
      else {
        if (!crs.has(it.changeRequest)) errors.push(`${id}: CR ${it.changeRequest} не найден в change-requests.json`);
        if (crRefs.has(it.changeRequest)) errors.push(`${id}: CR ${it.changeRequest} уже есть в бэклоге`);
        crRefs.add(it.changeRequest);
      }
    }
    if (it.status === "ready" && it.type === "story") {
      const st = it.story && stories.get(it.story);
      if (!st || !Array.isArray(st.ac) || !st.ac.length) errors.push(`${id}: ready-story без AC в эпик-матрице`);
    }
    if (["in_sprint", "done"].includes(it.status) && !/^S-\d{2,3}$/.test(String(it.sprint || ""))) {
      errors.push(`${id}: status ${it.status} требует sprint S-NN`);
    }
    for (const t of it.tickets || []) {
      if (!/^T-\d{4}$/.test(String(t))) errors.push(`${id}: ticket ${t} не T-NNNN`);
      else if (ticketRefs.has(t)) errors.push(`${id}: ticket ${t} уже привязан`);
      else ticketRefs.add(t);
    }
  }

  const sortedOrders = [...orders].sort((a, b) => a - b);
  for (let i = 0; i < sortedOrders.length; i++) {
    if (sortedOrders[i] !== i + 1) {
      errors.push(`порядок бэклога не непрерывен: ожидалось ${i + 1}, получено ${sortedOrders[i]}`);
      break;
    }
  }
  const ordered = [...items].sort((a, b) => (a.order || 0) - (b.order || 0));
  if (ordered.length) {
    const top = ordered[0];
    if (top.status === "new" || top.status === "refining") {
      errors.push(`DEEP: верхний элемент ${top.id} (order 1) не отрефайнен (status=${top.status})`);
    }
  }
  const byStatus = {};
  for (const it of items) byStatus[it.status] = (byStatus[it.status] || 0) + 1;
  return {
    ok: errors.length === 0,
    errors,
    stats: {
      items: items.length,
      byStatus,
      top: ordered[0] ? { id: ordered[0].id, title: ordered[0].title, score: (() => { try { return scoreItem(ordered[0]); } catch { return null; } })() } : null,
    },
  };
}

export function planSprint({ backlog, epics, sprint, capacity, apply = false, allowedTypes = null }) {
  if (!/^S-\d{2,3}$/.test(String(sprint || ""))) throw new Error("нужен sprint вида S-NN");
  const cap = capacity ?? backlog.capacity_per_sprint_sp ?? 0;
  if (!(cap > 0)) throw new Error("capacity_sp должна быть >0");
  const ordered = [...(backlog.items || [])].sort((a, b) => a.order - b.order);
  const selected = [];
  const skipped = [];
  let used = 0;
  for (const it of ordered) {
    if (it.status !== "ready") continue;
    if (allowedTypes && !allowedTypes.includes(it.type)) {
      skipped.push({ id: it.id, points: it.points ?? null, reason: `тип ${it.type} не разрешён для этого типа спринта` });
      continue;
    }
    if (!isValidStoryPoints(it.points)) {
      skipped.push({ id: it.id, points: null, reason: "нет story points (нужна кросс-эстимация: estimation:tick --apply)" });
      continue;
    }
    if (it.points > cap - used) {
      skipped.push({ id: it.id, points: it.points, reason: "не помещается в ёмкость спринта (story points)" });
      continue;
    }
    selected.push({ ...it });
    used += it.points;
  }
  const backlogOut = structuredClone(backlog);
  const epicsOut = structuredClone(epics);
  if (apply) {
    for (const sel of selected) {
      const it = backlogOut.items.find((x) => x.id === sel.id);
      it.status = "in_sprint";
      it.sprint = sprint;
      if (it.story) {
        for (const e of epicsOut.epics || []) {
          const st = (e.stories || []).find((s) => s.id === it.story);
          if (st) st.sprint = sprint;
        }
      }
    }
  }
  const bySlot = {};
  for (const s of selected) (bySlot[s.area] = bySlot[s.area] || []).push(s.id);
  return { ok: true, sprint, capacity: cap, used, remaining: cap - used, selected, skipped, bySlot, backlog: backlogOut, epics: epicsOut };
}
