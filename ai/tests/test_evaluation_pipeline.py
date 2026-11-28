"""Unit tests verifying FitSync Module 4 ML evaluation metrics (classification, mIoU, ranking, latency)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

EVAL_DIR = Path(__file__).resolve().parents[1] / "evaluation"
if str(EVAL_DIR) not in sys.path:
    sys.path.insert(0, str(EVAL_DIR))

import evaluate_models as E  # noqa: E402


def test_classification_metrics_and_threshold_calibration():
    labels = ["top", "bottom", "dress"]
    y_true = np.array(["top", "top", "bottom", "bottom", "dress", "dress"])
    y_pred = np.array(["top", "bottom", "bottom", "bottom", "dress", "dress"])
    probs = np.array(
        [
            [0.92, 0.05, 0.03],
            [0.40, 0.42, 0.18],  # wrong, low-confidence prediction
            [0.05, 0.90, 0.05],
            [0.10, 0.85, 0.05],
            [0.04, 0.06, 0.90],
            [0.05, 0.05, 0.90],
        ]
    )
    m = E.compute_classification_metrics(y_true, y_pred, labels, probs=probs)
    assert m["n_samples"] == 6
    assert abs(m["accuracy"] - 5 / 6) < 1e-3
    assert len(m["confusion_matrix"]) == 3
    assert set(m["per_class"].keys()) == set(labels)
    # At threshold 0.60, the low-confidence mistake is filtered -> 100% accuracy on confident predictions
    th60 = next(r for r in m["threshold_calibration"] if r["threshold"] == 0.60)
    assert th60["accuracy_on_confident"] == 1.0
    assert th60["uncertain_rate"] > 0.0


def test_segmentation_miou():
    gt = [np.array([[0, 1], [1, 2]])]
    pr = [np.array([[0, 1], [2, 2]])]
    res = E.compute_segmentation_miou(gt, pr, class_ids=[0, 1, 2])
    # class 0: 1/1 = 1.0; class 1: 1/2 = 0.5; class 2: 1/2 = 0.5 -> mIoU = 0.6667
    assert res["per_class_iou"]["0"] == 1.0
    assert res["per_class_iou"]["1"] == 0.5
    assert res["per_class_iou"]["2"] == 0.5
    assert abs(res["miou"] - (2.0 / 3.0)) < 1e-3


def test_ranking_metrics_fitb_and_mrr():
    scores = [
        [0.9, 0.2, 0.1, 0.05],  # truth=0 -> rank 1
        [0.2, 0.8, 0.7, 0.1],   # truth=2 -> rank 2
    ]
    res = E.compute_ranking_metrics(scores, [0, 2])
    assert res["fitb_hit_at_1"] == 0.5
    assert res["mrr"] == 0.75


def test_duplicate_embedding_detection():
    X = np.array([[1.0, 0.0], [1.0, 0.0], [0.0, 1.0]], dtype=np.float32)
    assert E.check_duplicate_embeddings(X) == 1
