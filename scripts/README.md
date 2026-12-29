# Product Dataset Ingestion Pipeline

This pipeline ingests product CSV exports from Ultimate Web Scraper (for brands such as **H&M**, **Padini**, and **Uniqlo**), downloads product images politely into organized folders, and produces a deduplicated metadata catalog.

## Setup

Install the Python dependencies:

```bash
pip install -r requirements.txt
```

## How to Use

1. Export scraped product CSVs from Ultimate Web Scraper and drop them into `data/raw/`.
   - Name files using `<brand>_<category>.csv` when your CSV does not contain explicit `brand` and `category` columns (for example: `uniqlo_tops.csv`, `hm_dresses.csv`, `padini_pants.csv`).
   - Common column headers (`title`/`name`, `price`, `image_url`/`img`, `product_url`/`url`, `brand`, `category`) are detected automatically.

2. Run the ingestion script from the repository root:

```bash
python scripts/build_dataset.py
```

### Useful Options

```bash
# Process specific CSV files instead of scanning all of data/raw/
python scripts/build_dataset.py data/raw/uniqlo_tops.csv data/raw/padini_pants.csv

# Preview column detection and deduplication without downloading images
python scripts/build_dataset.py --dry-run

# Override brand/category for a single export and adjust polite delay
python scripts/build_dataset.py data/raw/export.csv --brand hm --category shirts --delay 0.5

# Save failed download details to a JSON report
python scripts/build_dataset.py --error-report dataset/download_errors.json
```

## Output Structure

- `dataset/<brand>/<category>/<sanitized_id>.jpg` — downloaded product images (ignored by Git to keep the repo lightweight).
- `dataset/catalog_metadata.json` — clean, deduplicated product metadata tracked in Git.

## Syncing into FitSync's Catalog UI

To publish downloaded items from `dataset/catalog_metadata.json` into FitSync's local Catalog (`public/demo-catalog/catalog.json`):

```bash
python scripts/import_dataset_to_catalog.py
```

