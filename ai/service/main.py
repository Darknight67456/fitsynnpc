"""FitSync AI service. Run:  uvicorn main:app --reload --port 8000"""
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
import io
import json
import os
from zoneinfo import ZoneInfo

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image
from pydantic import BaseModel

import colortheory
import compat
import features
import insights
import recommend as R
import stylist
import tagger
from smart_fashion.key_config import load_service_env
from smart_fashion.router import build_fashion_router
from smart_fashion.trend_radar import fetch_trends, summarize_week, trend_store
from tryon.router import build_tryon_router

load_service_env()


async def _trend_scheduler_loop() -> None:
    """Run Trend Radar refresh daily at 03:13 MYT (and weekly summary on Mondays)."""
    myt = ZoneInfo("Asia/Kuala_Lumpur")
    while True:
        now = datetime.now(myt)
        next_run = now.replace(hour=3, minute=13, second=0, microsecond=0)
        if next_run <= now:
            next_run += timedelta(days=1)
        await asyncio.sleep(max(1.0, (next_run - now).total_seconds()))
        await asyncio.to_thread(fetch_trends, None, trend_store)
        if datetime.now(myt).weekday() == 0:
            await asyncio.to_thread(summarize_week, trend_store)


def _refresh_trends_if_stale() -> None:
    """Fill the Trend Radar cache on startup when it is empty or older than a day (needs SERPAPI_KEY)."""
    if not os.getenv("SERPAPI_KEY", "").strip():
        return
    items = trend_store.get_all_keywords(allow_dev_seed=False)
    newest = max((i.fetched_at for i in items), default=None)
    if newest is None or datetime.now(newest.tzinfo) - newest > timedelta(hours=24):
        fetch_trends(None, trend_store)
    if trend_store.get_summary(allow_dev_seed=False) is None:
        summarize_week(trend_store)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    task: asyncio.Task | None = None
    # Runs in the background so the server answers requests straight away.
    warmup = asyncio.create_task(asyncio.to_thread(_refresh_trends_if_stale))
    if os.getenv("ENABLE_TREND_SCHEDULER", "0") == "1":
        task = asyncio.create_task(_trend_scheduler_loop())
    try:
        yield
    finally:
        warmup.cancel()
        if task is not None:
            task.cancel()


app = FastAPI(
    title='FitSync AI & Smart Fashion Server',
    version='1.4.0',
    description=(
        'FitSync central FastAPI service hosting Modules 1–3 legacy endpoints and '
        'Module 4 Smart Fashion AI (/api/v1/fashion/*), try-on and chat APIs.'
    ),
    lifespan=_lifespan,
)
app.add_middleware(CORSMiddleware, allow_origins=os.getenv('ALLOW_ORIGINS', '*').split(','),
                   allow_methods=['*'], allow_headers=['*'])
app.include_router(build_fashion_router())
app.include_router(build_tryon_router())


def flatten_on_white(img: Image.Image) -> Image.Image:
    """Cut-out photos have a transparent background. Put them on white before the AI looks at them."""
    img = img.convert('RGBA')
    bg = Image.new('RGBA', img.size, (255, 255, 255, 255))
    return Image.alpha_composite(bg, img).convert('RGB')


@app.get('/health')
def health():
    return {'ok': True}


@app.post('/embed')
async def embed(file: UploadFile = File(...)):
    try:
        img = flatten_on_white(Image.open(io.BytesIO(await file.read())))
    except Exception:
        raise HTTPException(400, 'Could not read that image.')
    return {'embedding': features.embed_images([img])[0].tolist(),
            'color_feat': features.color_feat(img).tolist()}


class Item(BaseModel):
    id: str
    name: str = ''
    category: str
    season: str = 'all'
    formality: int = 2
    subtype: str | None = None                    # accessories only: bag, watch, ring...
    formality_levels: list[int] | None = None     # every level the item suits (all 5 = all occasions)
    wear_count: int = 0
    embedding: list[float]


class Request(BaseModel):
    event: str
    items: list[Item]
    formality: int | None = None      # optional: the user picked it
    weather: str | None = None        # optional: 'hot' | 'rainy' | 'cool' | 'all'
    outerwear: str = 'auto'           # 'auto' | 'yes' | 'no'
    accessories: list[str] = []       # accessory types to add: 'bag', 'watch', 'ring', ...


def ask_llm(prompt: str, max_tokens: int = 400):
    """Asks whichever AI chat service has a key set. Returns the answer text, or None.
    GEMINI_API_KEY -> Google Gemini (free tier). ANTHROPIC_API_KEY -> Claude. Neither -> None."""
    try:
        if os.getenv('GEMINI_API_KEY'):
            from google import genai
            client = genai.Client(api_key=os.environ['GEMINI_API_KEY'])
            res = client.models.generate_content(
                model=os.getenv('GEMINI_MODEL', 'gemini-2.5-flash'), contents=prompt)
            return res.text
        if os.getenv('ANTHROPIC_API_KEY'):
            import anthropic
            msg = anthropic.Anthropic(api_key=os.environ['ANTHROPIC_API_KEY']).messages.create(
                model=os.getenv('ANTHROPIC_MODEL', 'claude-sonnet-5-5'), max_tokens=max_tokens,
                messages=[{'role': 'user', 'content': prompt}])
            return msg.content[0].text
    except Exception:
        return None
    return None


def parse_json(text):
    """Chat models sometimes wrap JSON in ```json fences. Strip them, then parse."""
    text = text.strip()
    if text.startswith('```'):
        text = text.split('\n', 1)[1] if '\n' in text else text
        text = text.rsplit('```', 1)[0]
    return json.loads(text)


def llm_interpret(event: str):
    """Optional: the chat AI reads the event text. Returns (formality, weather) or None."""
    text = ask_llm(
        'Event: ' + event + '\nReturn ONLY JSON like {"formality": 3, "weather": "hot"}. '
        'formality: 1 loungewear, 2 casual, 3 smart casual, 4 business, 5 formal. '
        'weather: hot (sunny/outdoor in Malaysia), rainy, cool (air-con/cold), or all.', 100)
    try:
        data = parse_json(text) if text else None
        w = str(data['weather'])
        return (int(data['formality']), w if w in R.WEATHER_PROMPTS else 'all') if data else None
    except Exception:
        return None


def llm_reasons(event, outfits):
    """Optional: one friendly sentence per outfit. Returns a list of strings or None."""
    lines = [f"{i + 1}. " + ', '.join(p['name'] for p in o['parts']) for i, o in enumerate(outfits)]
    text = ask_llm(
        f'Event: {event}\nOutfits:\n' + '\n'.join(lines) +
        '\nWrite ONE short sentence (max 20 words) per outfit saying why it suits the event. '
        'Return ONLY a JSON list of strings.', 400)
    try:
        out = parse_json(text) if text else None
        return out if out and len(out) == len(outfits) else None
    except Exception:
        return None


@app.post('/recommend')
def recommend(req: Request):
    if not req.event.strip():
        raise HTTPException(400, 'Describe the event first.')
    items = [i.model_dump() for i in req.items]
    for i in items:
        i['embedding'] = np.array(i['embedding'], dtype=np.float32)

    text_vec = features.embed_text([req.event])[0]

    formality, weather = req.formality, req.weather
    if formality is None or weather is None:
        guess = llm_interpret(req.event)
        if guess is None:                                          # no AI chat key: zero-shot with Fashion-CLIP
            fv = features.embed_text(R.FORMALITY_PROMPTS)
            wv = dict(zip(R.WEATHER_PROMPTS, features.embed_text(list(R.WEATHER_PROMPTS.values()))))
            guess = R.understand_event(text_vec, fv, wv)
        formality = formality if formality is not None else guess[0]
        weather = weather if weather is not None else guess[1]
    formality = max(1, min(5, formality))

    scores = R.score_items(items, text_vec, formality, weather)
    chosen, missing, notes = R.build_outfits(items, scores, weather, req.outerwear, req.accessories)
    if missing:
        return {'formality': formality, 'weather': weather, 'outfits': [], 'notes': [],
                'message': 'Add ' + ' and '.join(missing) + ' to your wardrobe to get outfits.'}

    reasons = llm_reasons(req.event, chosen) or [R.template_reason(c, formality, weather) for c in chosen]
    return {'formality': formality, 'weather': weather, 'message': '', 'notes': notes,
            'outfits': [{'item_ids': [p['id'] for p in c['parts']],
                         'score': round(c['score'], 3), 'reason': r}
                        for c, r in zip(chosen, reasons)]}


# ---------------- Style assistant: selfie + a question ----------------

ACCESSORY_TYPES = ['bag', 'watch', 'ring', 'necklace', 'earrings', 'bracelet', 'brooch', 'neckwear',
                   'hat', 'hairwear', 'eyewear', 'gloves', 'legwear', 'belt']
TARGET_PHRASES = {
    'top': 'a shirt, blouse or T-shirt', 'bottom': 'trousers, jeans or a skirt', 'dress': 'a dress',
    'outerwear': 'a jacket, blazer or coat', 'shoes': 'shoes, sneakers or heels',
    'accessories': 'accessories and jewelry', 'bag': 'a handbag or backpack', 'watch': 'a wrist watch',
    'ring': 'a ring', 'necklace': 'a necklace', 'earrings': 'earrings', 'bracelet': 'a bracelet',
    'brooch': 'a brooch', 'neckwear': 'a scarf, tie or shawl', 'hat': 'a hat or cap',
    'hairwear': 'a hair clip or hair band', 'eyewear': 'glasses or sunglasses', 'gloves': 'gloves',
    'legwear': 'stockings or socks', 'belt': 'a belt',
}


def llm_intent(question, worn, allowed):
    """Optional: the chat AI works out what the person is asking for. Returns (targets, event) or None."""
    text = ask_llm(
        f'A person is wearing: {worn}.\nThey ask: "{question}"\n'
        f'Which kinds of item from their wardrobe do they want? Choose from: {", ".join(allowed)}. '
        '"suggest accessories" means several accessory types. '
        'Also give a short "event" (like "wedding" or "office") if they mention one, else "". '
        'Return ONLY JSON like {"targets": ["bottom"], "event": ""}.', 200)
    try:
        data = parse_json(text) if text else None
        targets = [t for t in (data or {}).get('targets', []) if t in allowed]
        return (targets, str(data.get('event', ''))) if targets else None
    except Exception:
        return None


def zero_shot_targets(question, wardrobe):
    """No chat AI: Fashion-CLIP compares the question with a description of each kind of item,
    considering only the kinds the person actually owns."""
    owned_acc = [t for t in ACCESSORY_TYPES if any(i['category'] == 'accessory' and i.get('subtype') == t for i in wardrobe)]
    owned = {i['category'] for i in wardrobe if i['category'] != 'accessory'} | set(owned_acc)
    names = [n for n in TARGET_PHRASES if n in owned or (n == 'accessories' and owned_acc)] or list(TARGET_PHRASES)
    sims = features.embed_text([TARGET_PHRASES[n] for n in names]) @ features.embed_text([question])[0]
    best = names[int(np.argmax(sims))]
    return owned_acc[:4] if best == 'accessories' else [best]


def llm_stylist_reasons(question, worn, results):
    lines = [f"{i + 1}. {r['target']}: " + ', '.join(p['item']['name'] for p in r['picks']) for i, r in enumerate(results)]
    text = ask_llm(
        f'A person wearing {worn} asked: "{question}"\nSuggestions from their wardrobe:\n' + '\n'.join(lines) +
        '\nWrite ONE short friendly sentence (max 22 words) per line explaining why these go with what they wear. '
        'Return ONLY a JSON list of strings.', 500)
    try:
        out = parse_json(text) if text else None
        return out if out and len(out) == len(results) else None
    except Exception:
        return None


@app.post('/assist')
async def assist(photo: UploadFile = File(...), prompt: str = Form(''), items: str = Form('[]')):
    """A photo of a person plus a question -> what they are wearing, and what from their wardrobe goes with it."""
    try:
        img = Image.open(io.BytesIO(await photo.read())).convert('RGB')
        wardrobe = json.loads(items)
    except Exception:
        raise HTTPException(400, 'Could not read the photo or the wardrobe.')
    for i in wardrobe:
        i['embedding'] = np.array(i['embedding'], dtype=np.float32)

    garments, is_person = stylist.analyze(img)
    mode = 'person'
    if not is_person:                                  # a photo of one item: classify the whole picture instead
        one = tagger.single_item(img)
        if one:
            garments, mode = [one], 'item'
    if not garments:
        return {'detected': [], 'targets': [], 'formality': None, 'mode': mode, 'message':
                'I could not see any clothes. Try a clear photo with your whole outfit in view and good light.'}
    for g, v in zip(garments, features.embed_images([g['crop'] for g in garments])):
        g['embedding'] = v
        tagger.refine_garment(g)                      # trained model double-checks top / jacket / dress / accessory type

    fv = features.embed_text(R.FORMALITY_PROMPTS)
    body = [g for g in garments if g['category'] != 'accessory'] or garments
    formality = float(np.mean([R.expected_formality(g['embedding'], fv) for g in body]))

    worn = ', '.join(f"{g['subtype'] or g['category']} (color {g['color']})" for g in garments)
    question = prompt.strip() or 'What goes well with what I am wearing?'
    allowed = ['top', 'bottom', 'dress', 'outerwear', 'shoes'] + ACCESSORY_TYPES
    intent = llm_intent(question, worn, allowed)
    if intent:
        targets, event = intent
    else:
        targets, event = zero_shot_targets(question, wardrobe), ''
    text_vec = features.embed_text([event])[0] if event.strip() else None

    anchors = [g for g in garments if (g['subtype'] or g['category']) not in targets]
    results = stylist.rank_targets(anchors, targets, wardrobe, text_vec, formality)
    shown = [r for r in results if r['picks']]
    reasons = (llm_stylist_reasons(question, worn, shown) if shown else None) or [
        f"Matches the style and dress code of what you are wearing ({R.FORMALITY_NAMES.get(round(formality), 'casual')})." for _ in shown]
    reason_of = {id(r): why for r, why in zip(shown, reasons)}

    return {
        'formality': round(formality, 1), 'event': event, 'message': '', 'mode': mode,
        'detected': [{'category': g['category'], 'subtype': g['subtype'], 'color': g['color'],
                      'image': stylist.thumbnail_data_uri(g['crop'])} for g in garments],
        'targets': [{'target': r['target'], 'reason': reason_of.get(id(r), ''),
                     'picks': [{'item_id': p['item']['id'], 'score': round(p['score'], 3)} for p in r['picks']]}
                    for r in results],
    }


@app.post('/tag')
async def tag(photo: UploadFile = File(...)):
    """One clothing photo -> suggested tags + its fingerprint. Nothing is saved anywhere."""
    try:
        img = Image.open(io.BytesIO(await photo.read())).convert('RGBA')
    except Exception:
        raise HTTPException(400, 'Could not read that image.')
    img = flatten_on_white(img)
    garments = stylist.detect_garments(img)
    result = tagger.suggest(img, garments)
    result['embedding'] = features.embed_images([img])[0].tolist()      # same as /embed, so the site can find similar items
    return result


# ---------------- Module 3: color theory ----------------

class ColorItem(BaseModel):
    id: str
    color: str
    category: str = ''
    subtype: str | None = None
    embedding: list[float] | None = None


class ColorMatchRequest(BaseModel):
    anchor: ColorItem
    candidates: list[ColorItem]
    undertone: str | None = None
    per_group: int = 3


class ColorCheckRequest(BaseModel):
    items: list[ColorItem]
    undertone: str | None = None


def _undertone(value):
    return value if value in ('warm', 'cool', 'neutral') else None


@app.post('/color-match')
def color_match(req: ColorMatchRequest):
    """One item -> the best color partners from the wardrobe, grouped by kind, each with a score and a reason."""
    style_fn = compat.pair_score if compat.available() else None
    groups = colortheory.match(req.anchor.model_dump(), [c.model_dump() for c in req.candidates],
                               _undertone(req.undertone), max(1, min(req.per_group, 6)), style_fn)
    return {'groups': groups, 'learned_score': style_fn is not None}


@app.post('/color-score')
def color_score(req: ColorCheckRequest):
    """2 to 5 items -> one color score, the scheme, a reason, and the piece that hurts the harmony most."""
    items = [i.model_dump() for i in req.items][:5]
    if len(items) < 2:
        raise HTTPException(400, 'Choose at least 2 items.')
    return colortheory.check_outfit(items, _undertone(req.undertone))


@app.post('/undertone')
async def undertone(photo: UploadFile = File(...)):
    """A selfie -> a guess at skin undertone. Lighting changes it a lot, so the website lets the user correct it."""
    try:
        img = Image.open(io.BytesIO(await photo.read())).convert('RGB')
    except Exception:
        raise HTTPException(400, 'Could not read that image.')
    rgb, part = stylist.skin_color(img)
    if rgb is None:
        return {'undertone': None, 'message': 'I could not find a face or skin in that photo. Try a closer photo in daylight.'}
    kind, confidence, _ = colortheory.undertone_from_rgb(rgb)
    return {'undertone': kind, 'confidence': round(confidence, 2), 'part': part,
            'color': '#%02x%02x%02x' % tuple(int(v) for v in rgb),
            'message': 'Lighting and camera color change this a lot, so check it against how you know your own skin.'}


@app.post('/color-selfie')
async def color_selfie(photo: UploadFile = File(...), undertone: str = Form(''), use_selfie_undertone: bool = Form(True),
                       items: str = Form('[]')):
    """A selfie -> the pieces being worn, the skin undertone, and a color verdict on the outfit with the person."""
    try:
        img = Image.open(io.BytesIO(await photo.read())).convert('RGB')
        wardrobe = json.loads(items)
    except Exception:
        raise HTTPException(400, 'Could not read the photo.')
    info = stylist.analyze_person(img)
    if not info['person'] or not info['garments']:
        return {'message': 'I could not see a person wearing clothes. Use a photo of yourself with your outfit in view, in good light.',
                'pieces': []}

    chosen = _undertone(undertone)
    est = None
    if info['skin_rgb'] is not None:
        kind, conf, _ = colortheory.undertone_from_rgb(info['skin_rgb'])
        est = {'value': kind, 'confidence': round(conf, 2), 'color': '#%02x%02x%02x' % tuple(int(v) for v in info['skin_rgb'])}
    if use_selfie_undertone and est and est['confidence'] >= 0.5:
        used, source = est['value'], 'selfie'
    else:
        used, source = chosen, 'chosen'

    pieces = info['garments']
    check_items = [{'id': str(i), 'color': g['color'], 'category': g['category'], 'subtype': g['subtype']} for i, g in enumerate(pieces)]
    verdict = colortheory.check_outfit(check_items, used)
    weakest, swaps = None, []
    if verdict['weakest']:
        k = int(verdict['weakest']['item_id'])
        weakest = {'index': k, 'gain_if_removed': verdict['weakest']['gain_if_removed']}
        swaps = colortheory.suggest_swaps(check_items, k, wardrobe, used)
    return {
        'message': '', 'score': verdict['score'], 'scheme': verdict['scheme'], 'reason': verdict['reason'],
        'undertone': {'used': used, 'source': source, 'estimate': est},
        'pieces': [{'category': g['category'], 'subtype': g['subtype'], 'color': g['color'],
                    'image': stylist.thumbnail_data_uri(g['crop']),
                    'fit': colortheory.fit_label(g['color'], used) if g['category'] in colortheory.NEAR_FACE else None}
                   for g in pieces],
        'weakest': weakest, 'swaps': swaps,
    }


# ---------------- Module 6: wardrobe insights and smart shopping ----------------

class InsightItem(BaseModel):
    id: str
    name: str | None = None
    category: str
    subtype: str | None = None
    color: str = '#808080'
    pattern: str | None = 'plain'
    season: str | None = 'all'
    formality: int | None = None
    formality_levels: list[int] | None = None
    wear_count: int | None = 0
    last_worn_at: str | None = None
    created_at: str | None = None
    price: float | None = None
    embedding: list[float] | None = None


class WearRow(BaseModel):
    item_id: str
    worn_on: str


class InsightsRequest(BaseModel):
    items: list[InsightItem]
    wears: list[WearRow] = []
    today: str | None = None


class ShoppingRequest(BaseModel):
    candidate: InsightItem
    items: list[InsightItem]
    wears: list[WearRow] = []
    today: str | None = None


def llm_wardrobe_note(report):
    """Optional: two friendly sentences from a chat AI. Returns None when no key is set. Never needed."""
    gaps = [g['title'] for g in report['gaps'][:3]]
    s = report['summary']
    prompt = ('You are a friendly stylist. In two short sentences, tell the user what stands out about their wardrobe. '
              f"Facts: {s['items']} items, {s['worn_recently']} worn in the last {s['window_days']} days, "
              f"{s['never_worn']} never worn, {s['rarely_worn']} rarely worn. Main gaps: {gaps}. "
              'Do not invent facts. No lists.')
    text = ask_llm(prompt, 150)
    return text.strip() if text else None


@app.post('/insights')
def wardrobe_insights(req: InsightsRequest):
    """Wardrobe -> usage (most worn, never or rarely worn), pieces that are hard to wear, and what is missing."""
    items = [i.model_dump() for i in req.items][:500]
    report = insights.analyze(items, [w.model_dump() for w in req.wears][:5000], req.today)
    report['note'] = llm_wardrobe_note(report) if len(items) >= 4 else None
    return report


@app.post('/shopping-check')
def shopping_check(req: ShoppingRequest):
    """A piece you are thinking of buying -> does it fit your wardrobe, is it a duplicate, does it fill a gap."""
    return insights.shopping_check(req.candidate.model_dump(), [i.model_dump() for i in req.items][:500],
                                   [w.model_dump() for w in req.wears][:5000], req.today)
