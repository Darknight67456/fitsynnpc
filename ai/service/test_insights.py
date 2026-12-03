"""Run:  python test_insights.py   (no model downloads needed)"""
import insights as I

TODAY = '2026-11-05'


def item(i, cat, color, **kw):
    return {'id': i, 'name': kw.pop('name', i), 'category': cat, 'color': color, 'pattern': kw.pop('pattern', 'plain'),
            'formality_levels': kw.pop('levels', [3]), 'season': 'all', 'wear_count': kw.pop('wc', 0),
            'created_at': kw.pop('added', '2026-01-01'), **kw}


# wardrobe: loud tops, only red/yellow-ish bottoms, no neutral bottom, one unworn jacket
W = [
    item('t1', 'top', '#e63946', wc=5, pattern='stripes'), item('t2', 'top', '#2a9d8f', wc=4, pattern='floral', last_worn_at='2026-10-20'), item('t3', 'top', '#f4a261', wc=3, pattern='check', last_worn_at='2026-10-15'),
    item('t4', 'top', '#264653', wc=2, last_worn_at='2026-10-10'), item('t5', 'top', '#8338ec', wc=0),
    item('b1', 'bottom', '#ff006e', wc=1, pattern='floral'), item('b2', 'bottom', '#ffbe0b', wc=0, pattern='stripes'),
    item('s1', 'shoes', '#ffffff', wc=6, last_worn_at='2026-11-02'),
    item('j1', 'outerwear', '#3a86ff', wc=0, added='2026-10-30'),
]
WEARS = [{'item_id': 't1', 'worn_on': '2026-11-01'}, {'item_id': 't1', 'worn_on': '2026-10-25'},
         {'item_id': 't2', 'worn_on': '2026-10-20'}, {'item_id': 'b1', 'worn_on': '2025-12-01'}]

r = I.analyze(W, WEARS, TODAY)
print('summary', r['summary'])
st = {u['item_id']: u['status'] for u in r['unworn']}
assert st.get('t5') == 'never' and st.get('b2') == 'never', st          # never worn, owned long enough
assert 'j1' not in st, 'a 6-day-old jacket must count as new, not unworn'
assert st.get('b1') == 'rarely', st                                     # one wear a year ago
assert r['most_worn'][0]['item_id'] == 't1'
kinds = [g['kind'] for g in r['gaps']]
print([g['title'] for g in r['gaps']])
assert 'basic' in kinds, 'should suggest a neutral basic'
basic = [g for g in r['gaps'] if g['kind'] == 'basic'][0]
assert basic['suggest']['category'] == 'bottom' and basic['suggest']['matches'] > basic['suggest']['of'] // 2

# a neutral bottom fixes it: shopping check on a black bottom beats a hot pink bottom
black = {'category': 'bottom', 'color': '#1a1a1a', 'pattern': 'plain', 'formality_levels': [3]}
pink = {'category': 'bottom', 'color': '#ff1493', 'pattern': 'plain', 'formality_levels': [3]}
a, b = I.shopping_check(black, W, WEARS, TODAY), I.shopping_check(pink, W, WEARS, TODAY)
print('black', a['score'], a['verdict'], a['headline']); print('pink', b['score'], b['verdict'], b['headline'])
assert a['score'] > b['score'] and a['verdict'] in ('buy', 'maybe')

# duplicate detection by fingerprint
emb = [1.0] + [0.0] * 511
W2 = [{**W[0], 'embedding': emb}] + W[1:]
dup = I.shopping_check({'category': 'top', 'color': '#e63946', 'pattern': 'plain', 'formality_levels': [3], 'embedding': emb}, W2, WEARS, TODAY)
assert dup['duplicates'] and dup['duplicates'][0]['level'] == 'duplicate', dup
print('duplicate ok:', dup['headline'])

# small wardrobe and bad input do not crash
assert I.analyze([], [], TODAY)['summary']['items'] == 0
assert I.analyze(W[:2], [], TODAY)['gaps'][0]['kind'] == 'size'
assert I.shopping_check({'category': 'hat'}, W, [], TODAY)['verdict'] == 'unknown'
print('all insights tests passed')
