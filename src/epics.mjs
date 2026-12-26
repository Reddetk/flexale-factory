export function validateEpics(epicsCfg, workplacesCfg) {
  const errors = [];
  const positions = new Map((workplacesCfg.positions || []).map((p) => [p.id, p]));
  const slots = new Map();
  for (const p of workplacesCfg.positions || []) {
    for (const s of p.specializations || []) slots.set(`${p.id}-${s}`, { position: p.id, specialization: s });
  }
  const seenEpics = new Set();
  const seenStories = new Set();
  const seenTickets = new Set();
  let stories = 0;
  let planned = 0;
  for (const epic of epicsCfg.epics || []) {
    const e = epic.id || "<без id>";
    if (!epic.id) errors.push("эпик без id");
    else if (!/^E-\d{2}$/.test(epic.id)) errors.push(`${e}: id должен быть E-NN`);
    else if (seenEpics.has(epic.id)) errors.push(`${e}: дубль эпика`);
    else seenEpics.add(epic.id);
    if (!epic.title) errors.push(`${e}: нет title`);
    if (!epic.goal) errors.push(`${e}: нет goal`);
    const list = epic.stories || [];
    if (!list.length) errors.push(`${e}: нет user stories`);
    for (const st of list) {
      const id = st.id || "<без id>";
      if (!st.id) errors.push(`${e}: story без id`);
      else if (!/^US-\d+\.\d+$/.test(st.id)) errors.push(`${id}: id должен быть US-NN.K`);
      else if (seenStories.has(st.id)) errors.push(`${id}: дубль story`);
      else seenStories.add(st.id);
      for (const f of ["as", "iWant", "soThat"]) {
        if (!st[f] || typeof st[f] !== "string") errors.push(`${id}: нет поля ${f}`);
      }
      if (!Array.isArray(st.ac) || !st.ac.length) errors.push(`${id}: нет AC`);
      else {
        if (st.ac.length > 5) errors.push(`${id}: AC больше 5`);
        for (const a of st.ac) {
          if (!/^Given .+, when .+, then .+/i.test(String(a))) errors.push(`${id}: AC не в GWT: ${String(a).slice(0, 60)}`);
        }
      }
      if (!st.role || !positions.has(st.role)) errors.push(`${id}: role ${st.role} не найдена в workplaces.json`);
      if (!st.area || !slots.has(st.area)) errors.push(`${id}: area ${st.area} не найден среди слотов`);
      else if (st.role && slots.get(st.area).position !== st.role) errors.push(`${id}: area ${st.area} не принадлежит позиции ${st.role}`);
      if (st.sprint !== null && st.sprint !== undefined && !/^S-\d{2,3}$/.test(String(st.sprint))) {
        errors.push(`${id}: sprint должен быть S-NN или null`);
      }
      if (st.sprint) planned++;
      for (const t of st.tickets || []) {
        if (!/^T-\d{4}$/.test(String(t))) errors.push(`${id}: ticket ${t} не T-NNNN`);
        else if (seenTickets.has(t)) errors.push(`${id}: тикет ${t} уже привязан к другой story`);
        else seenTickets.add(t);
      }
      stories++;
    }
  }
  return { ok: errors.length === 0, errors, stats: { epics: seenEpics.size, stories, planned } };
}
