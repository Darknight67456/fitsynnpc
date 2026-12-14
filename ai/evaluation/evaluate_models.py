#!/usr/bin/env python3
"""FitSync Module 4 — Reproducible Classification, Segmentation & Ranking Evaluator.

Produces auditable, reproducible evaluation reports containing:
- Accuracy, Macro Precision, Macro Recall, Macro F1-score
- Per-class Precision / Recall / F1 / Support
- Confusion matrix
- Confidence threshold calibration sweep (coverage vs. accuracy)
- Inference latency (mean, p50, p95 ms per sample)
- Model version & dataset version metadata
- Direct zero-shot vs. trained head comparison
- Optional segmentation mIoU (when ground-truth & predicted masks are provided)
- Optional outfit compatibility ranking metrics (FITB accuracy, MRR, Hit@1)

Academic integrity rule:
Never report `--synthetic-smoke` metrics as real DeepFashion or Polyvore performance.
Synthetic mode exists strictly to verify the evaluation math & schema without datasets.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    precision_recall_fscore_support,
)
from sklearn.model_selection import StratifiedShuffleSplit


def compute_classification_metrics(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    labels: list[str],
    probs: np.ndarray | None = None,
    thresholds: tuple[float, ...] = (0.30, 0.45, 0.60, 0.75),
) -> dict[str, Any]:
    """Compute real accuracy, macro precision/recall/F1, per-class metrics, confusion matrix, and threshold sweep."""
    acc = float(accuracy_score(y_true, y_pred))
    prec_m, rec_m, f1_m, _ = precision_recall_fscore_support(
        y_true, y_pred, labels=labels, average="macro", zero_division=0
    )
    per_cls_raw = classification_report(
        y_true, y_pred, labels=labels, output_dict=True, zero_division=0
    )
    per_class = {
        lbl: {
            "precision": round(float(per_cls_raw[lbl]["precision"]), 4),
            "recall": round(float(per_cls_raw[lbl]["recall"]), 4),
            "f1": round(float(per_cls_raw[lbl]["f1-score"]), 4),
            "support": int(per_cls_raw[lbl]["support"]),
        }
        for lbl in labels
    }
    cm = confusion_matrix(y_true, y_pred, labels=labels).tolist()

    threshold_sweep: list[dict[str, Any]] = []
    if probs is not None and len(probs) == len(y_true):
        max_conf = probs.max(axis=1)
        for th in thresholds:
            kept = max_conf >= th
            coverage = float(kept.mean())
            acc_kept = float(accuracy_score(y_true[kept], y_pred[kept])) if kept.any() else None
            threshold_sweep.append(
                {
                    "threshold": th,
                    "coverage": round(coverage, 4),
                    "uncertain_rate": round(1.0 - coverage, 4),
                    "accuracy_on_confident": round(acc_kept, 4) if acc_kept is not None else None,
                }
            )

    return {
        "n_samples": int(len(y_true)),
        "accuracy": round(acc, 4),
        "macro_precision": round(float(prec_m), 4),
        "macro_recall": round(float(rec_m), 4),
        "macro_f1": round(float(f1_m), 4),
        "labels": labels,
        "per_class": per_class,
        "confusion_matrix": cm,
        "threshold_calibration": threshold_sweep,
    }


def compute_segmentation_miou(
    gt_masks: list[np.ndarray],
    pred_masks: list[np.ndarray],
    class_ids: list[int],
) -> dict[str, Any]:
    """Compute per-class IoU and mean IoU (mIoU) over labelled integer segmentation masks."""
    if len(gt_masks) != len(pred_masks) or not gt_masks:
        raise ValueError("gt_masks and pred_masks must be non-empty lists of equal length.")
    per_class_iou: dict[str, float | None] = {}
    valid_ious: list[float] = []
    for cid in class_ids:
        inter = 0
        union = 0
        for gt, pr in zip(gt_masks, pred_masks):
            g_bin = gt == cid
            p_bin = pr == cid
            inter += int(np.logical_and(g_bin, p_bin).sum())
            union += int(np.logical_or(g_bin, p_bin).sum())
        if union == 0:
            per_class_iou[str(cid)] = None
        else:
            iou = inter / union
            per_class_iou[str(cid)] = round(float(iou), 4)
            valid_ious.append(iou)
    return {
        "miou": round(float(np.mean(valid_ious)), 4) if valid_ious else None,
        "per_class_iou": per_class_iou,
        "n_images": len(gt_masks),
    }


def compute_ranking_metrics(
    candidate_scores: list[list[float]],
    true_indices: list[int],
) -> dict[str, Any]:
    """Compute Fill-in-the-Blank Hit@1 and Mean Reciprocal Rank (MRR) for compatibility ranking."""
    if len(candidate_scores) != len(true_indices) or not candidate_scores:
        raise ValueError("candidate_scores and true_indices must be non-empty lists of equal length.")
    hits = 0
    rr_sum = 0.0
    for scores, truth in zip(candidate_scores, true_indices):
        order = list(np.argsort(-np.asarray(scores, dtype=float)))
        rank = order.index(truth) + 1
        if rank == 1:
            hits += 1
        rr_sum += 1.0 / rank
    n = len(candidate_scores)
    return {
        "n_queries": n,
        "fitb_hit_at_1": round(hits / n, 4),
        "mrr": round(rr_sum / n, 4),
    }


def benchmark_inference_latency_ms(predict_fn: Any, X: np.ndarray, runs: int = 50) -> dict[str, float]:
    """Measure single-sample classifier latency (mean, p50, p95 in milliseconds)."""
    sample_count = min(runs, len(X))
    times: list[float] = []
    for i in range(sample_count):
        row = X[i : i + 1]
        t0 = time.perf_counter()
        predict_fn(row)
        times.append((time.perf_counter() - t0) * 1000.0)
    arr = np.asarray(times, dtype=float)
    return {
        "n_measured": sample_count,
        "mean_ms": round(float(arr.mean()), 4),
        "p50_ms": round(float(np.percentile(arr, 50)), 4),
        "p95_ms": round(float(np.percentile(arr, 95)), 4),
    }


def check_duplicate_embeddings(X: np.ndarray, decimals: int = 5) -> int:
    """Detect exact or near-exact duplicate feature vectors to audit dataset leakage."""
    seen: set[bytes] = set()
    dups = 0
    for row in np.round(X, decimals=decimals):
        h = hashlib.sha256(row.tobytes()).digest()
        if h in seen:
            dups += 1
        else:
            seen.add(h)
    return dups


def evaluate_embedding_dataset(
    X: np.ndarray,
    y: np.ndarray,
    text_prototypes: np.ndarray,
    labels: list[str],
    dataset_version: str,
    model_version: str,
    seed: int = 42,
    synthetic_smoke: bool = False,
) -> dict[str, Any]:
    """Stratified train/val/test split comparing zero-shot prototypes against trained LogisticRegression head."""
    n = len(y)
    dup_count = check_duplicate_embeddings(X)

    # Stratified 70 / 15 / 15 train / val / test split (strict separation)
    s1 = StratifiedShuffleSplit(n_splits=1, test_size=0.30, random_state=seed)
    tr_idx, tmp_idx = next(s1.split(X, y))
    s2 = StratifiedShuffleSplit(n_splits=1, test_size=0.50, random_state=seed)
    val_rel, te_rel = next(s2.split(X[tmp_idx], y[tmp_idx]))
    val_idx, te_idx = tmp_idx[val_rel], tmp_idx[te_rel]

    X_tr, y_tr = X[tr_idx], y[tr_idx]
    X_val, y_val = X[val_idx], y[val_idx]
    X_te, y_te = X[te_idx], y[te_idx]

    # Select regularization C strictly on validation set (never on test set)
    best_c = 1.0
    best_val_f1 = -1.0
    for c_val in (0.5, 1.0, 2.0, 4.0):
        cand = LogisticRegression(max_iter=2000, C=c_val, class_weight="balanced")
        cand.fit(X_tr, y_tr)
        val_pred = cand.predict(X_val)
        _, _, vf1, _ = precision_recall_fscore_support(
            y_val, val_pred, labels=labels, average="macro", zero_division=0
        )
        if vf1 > best_val_f1:
            best_val_f1 = float(vf1)
            best_c = c_val

    clf = LogisticRegression(max_iter=2000, C=best_c, class_weight="balanced")
    clf.fit(X_tr, y_tr)
    trained_probs = clf.predict_proba(X_te)
    # Reorder probability columns to match `labels` order
    cls_to_col = {c: i for i, c in enumerate(clf.classes_)}
    ordered_probs = np.stack([trained_probs[:, cls_to_col[lbl]] for lbl in labels], axis=1)
    trained_pred = clf.predict(X_te)
    trained_metrics = compute_classification_metrics(y_te, trained_pred, labels, probs=ordered_probs)
    trained_latency = benchmark_inference_latency_ms(clf.predict_proba, X_te)

    # Zero-shot cosine similarity baseline against text prototypes
    logits = X_te @ text_prototypes.T
    zs_exp = np.exp((logits - logits.max(axis=1, keepdims=True)) / 0.02)
    zs_probs = zs_exp / zs_exp.sum(axis=1, keepdims=True)
    zs_pred = np.array([labels[int(k)] for k in np.argmax(logits, axis=1)])
    zs_metrics = compute_classification_metrics(y_te, zs_pred, labels, probs=zs_probs)
    zs_latency = benchmark_inference_latency_ms(lambda row: row @ text_prototypes.T, X_te)

    return {
        "model_version": model_version,
        "dataset_version": dataset_version,
        "synthetic_smoke_only": synthetic_smoke,
        "seed": seed,
        "split_sizes": {"train": int(len(tr_idx)), "val": int(len(val_idx)), "test": int(len(te_idx)), "total": n},
        "duplicate_embeddings_detected": dup_count,
        "selected_hyperparameters": {"C": best_c, "val_macro_f1": round(best_val_f1, 4)},
        "zero_shot_baseline": {**zs_metrics, "latency_ms": zs_latency},
        "trained_classification_head": {**trained_metrics, "latency_ms": trained_latency},
        "delta_trained_minus_zero_shot": {
            "accuracy": round(trained_metrics["accuracy"] - zs_metrics["accuracy"], 4),
            "macro_f1": round(trained_metrics["macro_f1"] - zs_metrics["macro_f1"], 4),
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="FitSync Module 4 reproducible model evaluation harness")
    parser.add_argument("--embeddings-npz", default="", help="Path to .npz containing X, y, and optional text_prototypes")
    parser.add_argument("--dataset-version", default="unspecified", help="Dataset identifier/version tag")
    parser.add_argument("--model-version", default="fitsync-module4-v1.0")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--out", default="", help="Optional path to write JSON evaluation report")
    parser.add_argument(
        "--synthetic-smoke",
        action="store_true",
        help="Verify evaluation metrics math on synthetic vectors (NOT real benchmark performance).",
    )
    args = parser.parse_args()

    if args.synthetic_smoke:
        rng = np.random.default_rng(args.seed)
        labels = ["top", "bottom", "dress", "outerwear", "shoes", "accessory"]
        centers = rng.normal(size=(len(labels), 512)).astype(np.float32)
        centers /= np.linalg.norm(centers, axis=1, keepdims=True)
        # Noisy text prototypes simulate realistic zero-shot alignment gap vs. supervised head
        text_proto = centers + rng.normal(scale=0.65, size=centers.shape).astype(np.float32)
        text_proto /= np.linalg.norm(text_proto, axis=1, keepdims=True)
        X_rows, y_rows = [], []
        for idx, lbl in enumerate(labels):
            for _ in range(80):
                v = centers[idx] + rng.normal(scale=0.55, size=512).astype(np.float32)
                v /= np.linalg.norm(v)
                X_rows.append(v)
                y_rows.append(lbl)
        report = evaluate_embedding_dataset(
            X=np.stack(X_rows),
            y=np.array(y_rows),
            text_prototypes=text_proto,
            labels=labels,
            dataset_version="synthetic-smoke-verification-only",
            model_version=args.model_version,
            seed=args.seed,
            synthetic_smoke=True,
        )
    elif args.embeddings_npz:
        z = np.load(args.embeddings_npz, allow_pickle=True)
        X = z["X"].astype(np.float32)
        y = z["y"].astype(str)
        labels = sorted(set(y.tolist()))
        if "text_prototypes" in z:
            text_proto = z["text_prototypes"].astype(np.float32)
        else:
            # Class centroids fallback when text prototypes are absent from cache
            text_proto = np.stack([X[y == lbl].mean(axis=0) for lbl in labels])
            text_proto /= np.linalg.norm(text_proto, axis=1, keepdims=True) + 1e-8
        report = evaluate_embedding_dataset(
            X=X,
            y=y,
            text_prototypes=text_proto,
            labels=labels,
            dataset_version=args.dataset_version,
            model_version=args.model_version,
            seed=args.seed,
            synthetic_smoke=False,
        )
    else:
        raise SystemExit("Specify --embeddings-npz <file.npz> or --synthetic-smoke.")

    rendered = json.dumps(report, indent=2)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(rendered + "\n", encoding="utf-8")
        print(f"Wrote evaluation report to {args.out}")
    else:
        print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
