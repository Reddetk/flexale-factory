export function validateBoards(boardsCfg, workplacesCfg) {
  const errors = [];
  const boards = boardsCfg.boards || {};
  const allowed = new Set(Object.keys(boards));
  const byBoard = {};
  for (const pos of workplacesCfg.positions || []) {
    if (!pos.board) {
      errors.push(`${pos.id}: не указан board`);
      continue;
    }
    if (!allowed.has(pos.board)) {
      errors.push(`${pos.id}: board ${pos.board} не описан в boards.json`);
      continue;
    }
    (byBoard[pos.board] = byBoard[pos.board] || []).push(pos.id);
  }
  for (const [name, b] of Object.entries(boards)) {
    if (!Array.isArray(b.states) || !b.states.length) errors.push(`board ${name}: пуст список states`);
    const listed = b.positions || [];
    if (!listed.length) errors.push(`board ${name}: пуст список positions`);
    for (const id of listed) {
      if (!(byBoard[name] || []).includes(id)) errors.push(`board ${name}: позиция ${id} не имеет board=${name} в workplaces.json`);
    }
    for (const id of byBoard[name] || []) {
      if (!listed.includes(id)) errors.push(`board ${name}: позиция ${id} не указана в списке ролей борда`);
    }
    if (name === "sprint" && (!Array.isArray(b.phases) || !b.phases.length)) {
      errors.push("board sprint: пуст список phases");
    }
  }
  return { ok: errors.length === 0, errors, byBoard };
}
