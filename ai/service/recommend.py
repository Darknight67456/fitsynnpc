"""Module 2 brain: scores wardrobe items for an event and builds outfits.
Pure numpy, so it can be tested without the AI model."""
from itertools import product

import numpy as np

import compat

FORMALITY_NAMES = {1: 'loungewear', 2: 'casual', 3: 'smart casual', 4: 'business', 5: 'formal'}
SEASON_NAMES = {'hot': 'hot and sunny', 'rainy': 'rainy', 'cool': 'cool or air-con'}

# Words used for zero-shot understanding of the event (Fashion-CLIP compares them with the event text).
FORMALITY_PROMPTS = [
    'comfortable loungewear, sleepwear or gym sportswear',
    'relaxed casual clothes like a T-shirt and jeans',
    'smart casual clothes like a polo, chinos or a nice blouse',
    'business attire for the office or a job interview',
    'formal attire for a wedding, graduation or ceremony',
]
WEATHER_PROMPTS = {
    'hot': 'light breathable clothes for a hot sunny day outdoors',
    'rainy': 'practical clothes for a rainy day',
    'cool': 'warm layered clothes for a cold air-conditioned place',
    'all': 'clothes for any ordinary day',
}


def weather_list(weather):
    """'hot,rainy' -> ['hot', 'rainy']. Anything that is not one of the three weathers (like 'all') is dropped."""
    return [w.strip() for w in str(weather or '').split(',') if w.strip() in SEASON_NAMES]


def _softmax(x, temp=0.02):
    z = (x - x.max()) / temp
    e = np.exp(z)
    return e / e.sum()


def understand_event(text_vec, formality_vecs, weather_vecs):
    """Zero-shot: which formality (1-5) and weather does this event text sound like?"""
    p = _softmax(formality_vecs @ text_vec)
    formality = float((p * np.arange(1, 6)).sum())
    names = list(weather_vecs)
    w = _softmax(np.stack([weather_vecs[n] for n in names]) @ text_vec)
    weather = names[int(w.argmax())]
    return round(formality), weather


def expected_formality(vec, formality_vecs):
    """Zero-shot: how formal does this photo's clothing look? (1 to 5, from image-vs-description similarity)"""
    p = _softmax(formality_vecs @ vec)
    return float((p * np.arange(1, 6)).sum())


def score_items(items, text_vec, formality, weather):
    """Returns {item_id: score between 0 and 1}. Higher = better for this event."""
    scores = {}
    for cat in {i['category'] for i in items}:
        group = [i for i in items if i['category'] == cat]
        fit = np.array([float(np.dot(text_vec, i['embedding'])) for i in group])
        rng = fit.max() - fit.min()
        fit = (fit - fit.min()) / rng if rng > 1e-9 else np.full(len(group), 0.5)
        for it, f in zip(group, fit):
            levels = it.get('formality_levels') or [it['formality']]
            gap = min(abs(l - formality) for l in levels)       # the closest occasion the item suits
            s = f - 0.2 * gap                                   # being far from the right formality costs a lot
            seasons = [x.strip() for x in str(it.get('season') or 'all').split(',')]      # an item can suit two weathers
            wanted = weather_list(weather)
            if wanted and 'all' not in seasons and not any(w in seasons for w in wanted):
                s -= 0.3                                        # wrong weather
            scores[it['id']] = float(s)
    lo, hi = min(scores.values()), max(scores.values())
    return {k: (v - lo) / (hi - lo) if hi > lo else 0.5 for k, v in scores.items()}


def harmony(parts):
    """How well the pieces go together: the average pair score from the trained compatibility model
    (compat.joblib), or plain photo similarity when that file is not there."""
    if len(parts) < 2:
        return 1.0
    sims = [compat.pair_score(a['embedding'], b['embedding']) for k, a in enumerate(parts) for b in parts[k + 1:]]
    return float(np.mean(sims))


def build_outfits(items, scores, weather, outerwear='auto', accessories=(), top_k=6, n=3,
                  structure='auto', must=()):
    """An outfit is shoes + EITHER a dress/one-piece OR a top and a bottom.
    outerwear: 'auto' (only when cool or rainy), 'yes' (always add one) or 'no'.
    accessories: accessory types to add, e.g. ['bag', 'watch']; the best item of each type is added.
    structure: 'auto', 'dress' (one-piece wanted) or 'separates' (top + bottom wanted).
    must: ids of items the person asked to wear; every outfit includes them.
    Returns (outfits, missing_required, notes)."""
    by_cat = {}
    for it in items:
        by_cat.setdefault(it['category'], []).append(it)
    notes = []

    must_items = [it for it in items if it['id'] in set(must)]
    must_cat = {}
    for it in must_items:
        must_cat.setdefault(it['category'], []).append(it)
    if must_cat.get('dress') and (must_cat.get('top') or must_cat.get('bottom')):
        notes.append('A dress and a top or bottom cannot be worn together, so the dress was left out.')
        must_items = [i for i in must_items if i['category'] != 'dress']
        must_cat.pop('dress')
    if must_cat.get('dress'):
        structure = 'dress'
    elif must_cat.get('top') or must_cat.get('bottom'):
        structure = 'separates'

    modes = []                                                   # each mode = the slots to fill
    can_sep = bool(by_cat.get('top') and by_cat.get('bottom'))
    can_dress = bool(by_cat.get('dress'))
    if structure == 'dress' and can_dress:
        modes.append(['dress'])
    elif structure == 'separates' and can_sep:
        modes.append(['top', 'bottom'])
    else:
        if structure != 'auto':
            notes.append('You have no dress saved, so these outfits use a top and bottom.' if structure == 'dress'
                         else 'You have no top and bottom pair saved, so these outfits use a dress.')
        if can_sep:
            modes.append(['top', 'bottom'])
        if can_dress:
            modes.append(['dress'])
    missing = []
    if not modes:
        missing.append('a dress, or a top and a bottom')
    if not by_cat.get('shoes'):
        missing.append('shoes')
    if missing:
        return [], missing, []

    want_outer = outerwear == 'yes' or bool(must_cat.get('outerwear')) or \
        (outerwear == 'auto' and any(w in ('cool', 'rainy') for w in weather_list(weather)))
    layer = []
    if want_outer:
        if by_cat.get('outerwear'):
            layer.append('outerwear')
        else:
            notes.append('You have no outerwear saved, so these outfits have none.')
    acc_by_type = {}
    for it in by_cat.get('accessory', []):
        acc_by_type.setdefault(it.get('subtype') or 'other', []).append(it)
    forced_acc = must_cat.get('accessory', [])                   # accessories the person named
    forced_types = {a.get('subtype') or 'other' for a in forced_acc}
    wanted = [t for t in dict.fromkeys(accessories) if acc_by_type.get(t) and t not in forced_types]
    for t in dict.fromkeys(accessories):
        if not acc_by_type.get(t):
            notes.append(f'You have no {t} saved, so these outfits have none.')

    combos = []
    for mode in modes:
        slots = mode + ['shoes'] + layer
        pools = []
        for s in slots:
            if must_cat.get(s):
                pools.append(must_cat[s][:1])                    # the person picked this piece
            else:
                pools.append(sorted(by_cat[s], key=lambda i: -scores[i['id']])[:top_k])
        for parts in product(*pools):
            item_score = float(np.mean([scores[p['id']] for p in parts]))
            fresh = float(np.mean([1 / (1 + p.get('wear_count', 0)) for p in parts]))   # nudges toward clothes you rarely wear
            combos.append({'parts': list(parts), 'item_score': item_score, 'harmony': harmony(parts), 'fresh': fresh})

    h = np.array([c['harmony'] for c in combos])
    rng = h.max() - h.min()
    for c, hn in zip(combos, (h - h.min()) / rng if rng > 1e-9 else np.full(len(h), 0.5)):
        c['score'] = 0.6 * c['item_score'] + 0.3 * float(hn) + 0.1 * c['fresh']

    combos.sort(key=lambda c: -c['score'])
    chosen = []
    for c in combos:                                   # pick the best, then ones that differ in enough pieces
        ids = {p['id'] for p in c['parts']}
        need = 2 if len(ids) >= 3 else 1
        if all(len(ids - {p['id'] for p in o['parts']}) >= need for o in chosen):
            chosen.append(c)
        if len(chosen) == n:
            break
    used = set()                                       # accessories already given to an earlier outfit
    for c in chosen:                                   # add the best item of each wanted accessory type
        for t in wanted:
            def fit(a, parts=c['parts']):
                sims = [compat.pair_score(a['embedding'], p['embedding']) for p in parts]
                return 0.7 * scores[a['id']] + 0.3 * float(np.mean(sims)) - (0.15 if a['id'] in used else 0)
            pick = max(acc_by_type[t], key=fit)        # the small penalty gives each outfit a different one when possible
            used.add(pick['id'])
            c['parts'] = c['parts'] + [pick]
        for a in forced_acc:
            c['parts'] = c['parts'] + [a]
    return chosen, [], notes


def template_reason(c, formality, weather):
    bits = [f"matches a {FORMALITY_NAMES.get(formality, 'casual')} event"]
    wanted = weather_list(weather)
    if wanted:
        bits.append('suits ' + ' or '.join(SEASON_NAMES[w] for w in wanted) + ' weather')
    if c['fresh'] > 0.5:
        bits.append('uses pieces you have rarely worn')
    return 'This outfit ' + ' and '.join(bits) + '.'
