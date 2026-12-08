"""產生可重現的測試 PDF（reportlab invariant 模式，位元組固定）。

用法：cd backend && uv run python ../scripts/make_fixtures.py [輸出目錄，預設 ../fixtures]

- dino_v1.pdf   雙欄。"momentum encoder" 出現四次（重複短語），EMA 句跨多行。
- dino_v2.pdf   換版：開頭插入新段落、改寫部分字句；"the teacher is updated" 連同前後文在附錄重複一次（多解候選）。
- byol.pdf      另一篇論文，含 EMA 段落。
- 文字皆為測試用改寫，非論文原文。
"""

from __future__ import annotations

import sys
from pathlib import Path

from reportlab import rl_config

rl_config.invariant = 1  # 固定時間戳與 ID，讓輸出位元組可重現

from reportlab.lib.pagesizes import letter  # noqa: E402
from reportlab.lib.utils import simpleSplit  # noqa: E402
from reportlab.pdfbase import pdfmetrics  # noqa: E402
from reportlab.pdfbase.ttfonts import TTFont  # noqa: E402
from reportlab.pdfgen import canvas  # noqa: E402

# 使用固定的 Liberation Sans（SIL OFL），讓 fixture 可重現並保留內嵌字型案例。
FONT_DIR = Path(__file__).resolve().parents[1] / "fixtures" / "fonts"
pdfmetrics.registerFont(TTFont("LiberationSans", str(FONT_DIR / "LiberationSans-Regular.ttf")))
pdfmetrics.registerFont(TTFont("LiberationSans-Bold", str(FONT_DIR / "LiberationSans-Bold.ttf")))

FONT = "LiberationSans"
SIZE = 9.5
LEAD = 12.5
W, H = letter
COLS = [(54, 300), (318, 558)]  # 左右欄 x 範圍
TOP = H - 110


P_INTRO = (
    "Self-supervised learning of visual features has recently matched supervised pretraining. "
    "We study a simple self-distillation framework in which a student network is trained to match "
    "the output of a teacher network on different views of the same image."
)
P_TEACHER = (
    "Unlike classic knowledge distillation, we do not have a teacher given a priori. Instead, "
    "we build it from past iterations of the student network. Concretely, we use an exponential "
    "moving average (EMA) on the student weights, i.e., a momentum encoder, to build the teacher. "
    "The update rule is theta_t = m theta_t + (1 - m) theta_s, with m following a cosine schedule."
)
P_MOMENTUM = (
    "The momentum encoder was first introduced for contrastive learning with a queue of negatives. "
    "In our setting the momentum encoder has no queue and acts more like a form of model ensembling. "
    "We observe that the momentum encoder constantly outperforms the student during training."
)
P_UPDATE = (
    "During training the teacher is updated after every step of the student, and gradients are "
    "propagated only through the student. Stopping the gradient on the teacher is essential."
)
P_COLLAPSE = (
    "To avoid collapse we combine centering and sharpening of the teacher outputs. Centering "
    "prevents one dimension from dominating, while sharpening has the opposite effect."
)
P_V2_NEW = (
    "Revised version. We add new experiments on larger backbones and clarify the training recipe. "
    "All numbers in this revision were re-run with three random seeds."
)
# 附錄重述：與正文完全相同的上下文，使 "the teacher is updated" 在 v2 出現兩個同分候選。
P_V2_RECAP = (
    "Appendix recap. The update rule is theta_t = m theta_t + (1 - m) theta_s, with m following a "
    "cosine schedule. " + P_UPDATE
)

P_BYOL_1 = (
    "BYOL relies on two neural networks, referred to as online and target networks, that interact "
    "and learn from each other. From an augmented view of an image, we train the online network to "
    "predict the target network representation of the same image under a different augmented view."
)
P_BYOL_2 = (
    "The target network uses the same architecture as the online network, but its parameters are an "
    "exponential moving average (EMA) of the online parameters. Given a target decay rate tau, after "
    "each training step we perform the update xi = tau xi + (1 - tau) theta."
)
P_BYOL_3 = (
    "Unlike contrastive methods, BYOL does not use negative pairs. Its stability depends on the slow "
    "moving target network together with the predictor on the online branch."
)


def draw_doc(path: Path, title: str, columns: list[list[str]]) -> None:
    c = canvas.Canvas(str(path), pagesize=letter, invariant=1)
    c.setTitle(title)
    c.setAuthor("fixture")
    c.setCreator("paperread fixtures")
    c.setFont("LiberationSans-Bold", 14)
    c.drawString(54, H - 72, title)
    c.setFont(FONT, SIZE)
    for (x0, x1), paras in zip(COLS, columns):
        y = TOP
        for p in paras:
            for line in simpleSplit(p, FONT, SIZE, x1 - x0):
                c.drawString(x0, y, line)
                y -= LEAD
            y -= LEAD * 0.8
    c.showPage()
    c.save()


def draw_reading_fixtures(out: Path) -> None:
    book = canvas.Canvas(str(out / "multi_page.pdf"), pagesize=letter, invariant=1)
    for i in range(3):
        book.setFont(FONT, 12)
        book.drawString(54, H - 72, f"Synthetic reading test - page {i + 1}")
        for x, lines in zip((54, 318), (
            ["momentum encoder", "An exponential moving average updates", "the teacher parameters."],
            ["momentum encoder", "The second phrase is in the right column."],
        )):
            for j, line in enumerate(lines):
                book.drawString(x, H - 115 - j * 18, line)
        book.showPage()
    book.save()
    blank = canvas.Canvas(str(out / "no_text_layer.pdf"), pagesize=letter, invariant=1)
    blank.rect(60, H - 300, 490, 200)
    blank.showPage()
    blank.save()


def draw_citations_fixture(out: Path) -> None:
    """citations.pdf：單欄，第 1 頁內文含 [1]、[2, 3] 引用，第 2 頁為 References 清單，供引用跳轉測試。"""
    c = canvas.Canvas(str(out / "citations.pdf"), pagesize=letter, invariant=1)
    c.setTitle("Citation Linking Test (fixture)")
    c.setAuthor("fixture")
    c.setCreator("paperread fixtures")
    c.setFont("LiberationSans-Bold", 14)
    c.drawString(54, H - 72, "Citation Linking Test (fixture)")
    c.setFont(FONT, SIZE)
    y = TOP
    for p in (
        "Foundational pretraining methods [1] established the baseline approach.",
        "Later extensions [2, 3] improved both accuracy and efficiency significantly.",
    ):
        for line in simpleSplit(p, FONT, SIZE, 558 - 54):
            c.drawString(54, y, line)
            y -= LEAD
        y -= LEAD * 0.8
    c.showPage()
    c.setFont("LiberationSans-Bold", 14)
    c.drawString(54, H - 72, "References")
    c.setFont(FONT, SIZE)
    y = TOP
    for p in (
        "[1] Alice Smith. Foundational pretraining methods. 2019.",
        "[2] Bob Jones. Accuracy improvements for pretraining. 2020.",
        "[3] Carol Lee. Efficient training at scale. 2021.",
    ):
        for line in simpleSplit(p, FONT, SIZE, 558 - 54):
            c.drawString(54, y, line)
            y -= LEAD
        y -= LEAD * 0.4
    c.showPage()
    c.save()


def main(out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    draw_doc(out / "dino_v1.pdf", "DINO-like: Self-Distillation with No Labels (fixture v1)",
             [[P_INTRO, P_TEACHER, P_UPDATE], [P_MOMENTUM, P_COLLAPSE]])
    draw_doc(out / "dino_v2.pdf", "DINO-like: Self-Distillation with No Labels (fixture v2)",
             [[P_V2_NEW, P_INTRO, P_TEACHER, P_UPDATE], [P_MOMENTUM, P_COLLAPSE, P_V2_RECAP]])
    draw_doc(out / "byol.pdf", "BYOL-like: Bootstrap Your Own Latent (fixture)",
             [[P_BYOL_1, P_BYOL_2], [P_BYOL_3]])
    draw_reading_fixtures(out)
    draw_citations_fixture(out)
    print("fixtures written to", out.resolve())


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "fixtures")
