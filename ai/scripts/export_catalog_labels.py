"""Export the team catalog as extra category labels for the DeepFashion tagger.

DeepFashion has no baju kurung, kebaya or baju melayu, so the tagger learns those shapes from the team's
catalog photos. A confirmed review category is used when present, otherwise the image-review suggestion.

  python ai/scripts/export_catalog_labels.py --catalog public/demo-catalog/catalog.json --out ai/data/catalog_labels.json

The output lists image paths relative to the catalog folder; pass that folder to train_tagger.py as --extra-root.
"""
import argparse
import json
import os
from collections import Counter

TAGGER_CATEGORIES = {'top', 'bottom', 'dress', 'outerwear'}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--catalog', required=True, help='path to public/demo-catalog/catalog.json')
    ap.add_argument('--out', required=True, help='where to write the labels JSON')
    a = ap.parse_args()

    with open(a.catalog, encoding='utf-8') as f:
        items = json.load(f)['items']

    rows = []
    for it in items:
        review = it.get('review') or {}
        suggested = it.get('suggested') or {}
        category = review.get('category') or suggested.get('category')
        if category not in TAGGER_CATEGORIES or not it.get('image'):
            continue
        rows.append({
            'id': it['id'],
            'image': it['image'],
            'category': category,
            'confirmed': bool(review.get('category')),
        })

    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(rows, f, indent=1)
    print(f'{len(rows)} labelled photos -> {a.out}')
    print('categories:', dict(Counter(r['category'] for r in rows)),
          '| confirmed by the team:', sum(r['confirmed'] for r in rows))


if __name__ == '__main__':
    main()
