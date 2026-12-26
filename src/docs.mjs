export function validateDocsConfig(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== "object") return { ok: false, errors: ["docs: конфиг пуст"], stats: { requiredPages: 0 } };
  if (cfg.provider !== "plane-pages") errors.push(`docs: provider должен быть plane-pages, получено ${cfg.provider}`);
  const pages = cfg.requiredPages;
  if (!Array.isArray(pages) || !pages.length) errors.push("docs: requiredPages должен быть непустым массивом");
  else for (const p of pages) if (typeof p !== "string" || !p.trim()) errors.push("docs: requiredPages содержит пустое имя");
  if (cfg.createOnInit !== true) errors.push("docs: createOnInit должен быть true");
  return { ok: errors.length === 0, errors, stats: { requiredPages: Array.isArray(pages) ? pages.length : 0, provider: cfg.provider } };
}

export function validateProjectDocs(pages, cfg) {
  const errors = [];
  const names = (pages || []).map((p) => String(p?.name || p?.title || ""));
  for (const req of cfg?.requiredPages || []) {
    if (!names.some((n) => n.includes(req))) errors.push(`docs: нет обязательной страницы «${req}» (есть: ${names.join(", ") || "—"})`);
  }
  return { ok: errors.length === 0, errors, stats: { pages: names.length } };
}
