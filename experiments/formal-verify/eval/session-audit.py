import sqlite3, os, json, re, collections, datetime

DB = os.path.expanduser('~/.local/share/opencode/opencode.db')
OUT = r'D:\stimy\Documents\study\flexale-factory\experiments\formal-verify\results\session-audit.json'

AUTO_PREFIXES = [
    'You are a subagent spawned',
    '"Answer the question briefly',
    'Answer the question briefly',
    'FACTORY-',
    'You are working in an isolated workspace. Read TASK.md',
    '# AGENT.md',
    'Ты пишешь утренний бриф',
    'Зрабі сённяшні выпуск',
    'Лимит бесплатной модели исчерпан',
    '422 POST /operatorrequests/answer',
]

CORR_RE = re.compile(r'(не так|неправильн|неверн|не работает|сломал|исправ|передела|заново|верни|регресс|падает|упал|провал|не проходит|опять|снова|не то|почему.*не|зачем|ты не|не уч[её]л|забыл|пропустил|ужас|плохо|криво|косяк|ошибк|баг|не могу|должно быть|вместо|надо было|fail|wrong|broken|doesn.t work|still|fix|again)', re.I)

TOPICS = {
    'state_gate_flow': re.compile(r'(статус|состояни|переход|state|transition|flow|жизненн|lifecycle|гейт|gate|блокир|block|тикет|ticket|канбан|kanban|спринт|sprint|очеред|queue|пайплайн|pipeline|workflow)', re.I),
    'auth_security': re.compile(r'(auth|аутентиф|авториз|доступ|прав[ао]|роль|role|безопасн|security|токен|token|парол|сесси|session|jwt|oauth)', re.I),
    'data_contract': re.compile(r'(миграц|migration|схем[аы]|schema|контракт|contract|api|бд|база данных|таблиц|модель данн|индекс)', re.I),
    'money_pricing': re.compile(r'(цен[аыу]|стоимост|скидк|марж|платеж|оплат|плат[её]ж|деньг|бюджет|расч[её]т|формул|pricing|price|discount|payment)', re.I),
    'concurrency': re.compile(r'(гонк|race|параллел|concurren|идемпотент|idempoten|дедлок|deadlock|блокиров|lock|retry|повтор)', re.I),
    'ui_frontend': re.compile(r'(верстк|css|стил|кнопк|интерфейс|ui|ux|цвет|шрифт|компонент)', re.I),
    'docs_text': re.compile(r'(документац|docs|readme|текст|эссе|стать|письм|перевед|реферат)', re.I),
}
FORMAL_TOPICS = ['state_gate_flow', 'auth_security', 'data_contract', 'money_pricing', 'concurrency']
CODE_DIR_RE = re.compile(r'(Diplom|AIAutomat|jira-gitlab-integration|bel-nauchpop|saymo|SayMo|twinniote|language-checker|flexale-factory)', re.I)

c = sqlite3.connect(DB)
c.row_factory = sqlite3.Row

def txt_of(data):
    try:
        j = json.loads(data)
        t = j.get('text', '') if isinstance(j, dict) else ''
        return t if isinstance(t, str) else str(t)
    except Exception:
        return ''

def is_auto(text):
    t = (text or '').lstrip()
    return any(t.startswith(p) for p in AUTO_PREFIXES)

sessions = {}
for r in c.execute("select id, project_id, directory, agent, title, time_created, time_updated, cost, tokens_input, tokens_output, tokens_reasoning from session_v2"):
    sessions[r['id']] = dict(r)

users_by_session = collections.defaultdict(list)
for r in c.execute("select session_id, data, time_created from session_message where type='user' order by time_created"):
    users_by_session[r['session_id']].append((r['time_created'], txt_of(r['data'])))

human = {}
for sid, s in sessions.items():
    msgs = users_by_session.get(sid, [])
    if not msgs:
        continue
    first = msgs[0][1] if msgs else ''
    if not is_auto(first):
        human[sid] = {
            'agent': s['agent'],
            'directory': s['directory'],
            'title': s['title'],
            'first': first[:200],
            'n_user': len(msgs),
            'followups': [m[1] for m in msgs[1:] if not is_auto(m[1])],
        }

for sid, h in human.items():
    text = '\n'.join([h['first']] + h['followups'])
    corr = [m for m in h['followups'] if CORR_RE.search(m)]
    h['correction_followups'] = len(corr)
    h['has_correction'] = len(corr) > 0
    h['repeat_correction'] = len(corr) >= 2
    h['topics'] = [k for k, rx in TOPICS.items() if rx.search(text)]
    h['formal_topic'] = [k for k in h['topics'] if k in FORMAL_TOPICS]
    h['correction_examples'] = [m[:160].replace('\n', ' ') for m in corr[:2]]

tool_total = 0
tool_errors = 0
tool_status = collections.Counter()
tool_names = collections.Counter()
tool_error_names = collections.Counter()
tool_error_sessions = set()
for r in c.execute("select session_id, data from session_part where type='tool'"):
    tool_total += 1
    try:
        d = json.loads(r['data'])
    except Exception:
        continue
    name = d.get('name', '?')
    tool_names[name] += 1
    st = d.get('state') or {}
    status = st.get('status', '?')
    tool_status[status] += 1
    meta = st.get('metadata') or {}
    exit_code = meta.get('exit')
    err = status in ('error', 'failed') or (isinstance(exit_code, int) and exit_code != 0) or bool(st.get('error'))
    if err:
        tool_errors += 1
        tool_error_names[name] += 1
        tool_error_sessions.add(r['session_id'])

by_dir = collections.Counter(h['directory'] for h in human.values())
top_dirs = by_dir.most_common(12)
corr_sessions = [h for h in human.values() if h['has_correction']]
formal_sessions = [h for h in human.values() if h['formal_topic']]
formal_corr = [h for h in corr_sessions if h['formal_topic']]
topic_counts = {k: sum(1 for h in human.values() if k in h['topics']) for k in TOPICS}
topic_corr_counts = {k: sum(1 for h in corr_sessions if k in h['topics']) for k in TOPICS}
formal_topic_sets = collections.Counter(tuple(sorted(h['formal_topic'])) for h in formal_sessions)
code_sessions = [h for h in human.values() if CODE_DIR_RE.search(h['directory'] or '')]
code_corr = [h for h in code_sessions if h['has_correction']]
code_stats = {
    'sessions': len(code_sessions),
    'user_messages': sum(h['n_user'] for h in code_sessions),
    'followups': sum(len(h['followups']) for h in code_sessions),
    'correction_followups': sum(h['correction_followups'] for h in code_sessions),
    'correction_sessions': len(code_corr),
    'correction_session_share': round(len(code_corr) / len(code_sessions), 4) if code_sessions else 0,
    'correction_followup_share': round(sum(h['correction_followups'] for h in code_sessions) / max(1, sum(len(h['followups']) for h in code_sessions)), 4),
}

out = {
    'generated_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    'db': DB,
    'sessions_total': len(sessions),
    'sessions_human_approx': len(human),
    'sessions_automated_approx': len(sessions) - len(human),
    'user_messages_human_approx': sum(h['n_user'] for h in human.values()),
    'human_followups_total': sum(len(h['followups']) for h in human.values()),
    'correction_followups_total': sum(h['correction_followups'] for h in human.values()),
    'correction_sessions': len(corr_sessions),
    'repeat_correction_sessions': sum(1 for h in human.values() if h.get('repeat_correction')),
    'correction_session_share': round(len(corr_sessions) / len(human), 4) if human else 0,
    'formal_topic_sessions': len(formal_sessions),
    'formal_topic_share': round(len(formal_sessions) / len(human), 4) if human else 0,
    'formal_correction_sessions': len(formal_corr),
    'formal_correction_share_of_correction': round(len(formal_corr) / len(corr_sessions), 4) if corr_sessions else 0,
    'topics': topic_counts,
    'topics_in_correction_sessions': topic_corr_counts,
    'formal_topic_combinations': [[list(k), v] for k, v in formal_topic_sets.most_common(12)],
    'code_sessions': code_stats,
    'top_directories_human': [[d, n] for d, n in top_dirs],
    'tool_total': tool_total,
    'tool_errors': tool_errors,
    'tool_error_rate': round(tool_errors / tool_total, 4) if tool_total else 0,
    'tool_error_sessions': len(tool_error_sessions),
    'tool_status': dict(tool_status),
    'tool_top': tool_names.most_common(12),
    'tool_error_top': tool_error_names.most_common(12),
}
os.makedirs(os.path.dirname(OUT), exist_ok=True)
open(OUT, 'w', encoding='utf-8').write(json.dumps(out, ensure_ascii=False, indent=2) + '\n')
print('written', OUT)
