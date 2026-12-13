from __future__ import annotations

import re
from dataclasses import dataclass

_SYMBOL_WORDS = {
    "=": " égal ",
    "==": " double égal ",
    "!=": " différent de ",
    "=>": " flèche ",
    "->": " flèche ",
    "+": " plus ",
    "&": " et ",
    "|": " ou ",
    "<": " inférieur à ",
    ">": " supérieur à ",
    "%": " pourcent ",
    "{": " accolade ouvrante ",
    "}": " accolade fermante ",
    "(": " parenthèse ouvrante ",
    ")": " parenthèse fermante ",
    "[": " crochet ouvrant ",
    "]": " crochet fermant ",
    ";": " point virgule, ",
    ":": " deux points, ",
    "/": " slash ",
    "\\": " antislash ",
    '"': " guillemet ",
    "'": " apostrophe ",
    "#": " dièse ",
    "*": " astérisque ",
}

_ORDINALS = [
    "premièrement",
    "deuxièmement",
    "troisièmement",
    "quatrièmement",
    "cinquièmement",
]

_EMOJI = re.compile(
    "[" "\U0001f300-\U0001faff" "\U00002600-\U000027bf" "\U0001f1e6-\U0001f1ff" "\u2b00-\u2bff" "\ufe0f\u200d" "]",
    flags=re.UNICODE,
)

_INLINE_CODE = re.compile(r"`([^`]+)`")
_IMAGE = re.compile(r"!\[([^\]]*)\]\(([^)]*)\)")
_LINK = re.compile(r"\[([^\]]+)\]\(([^)]*)\)")
_BARE_URL = re.compile(r"https?://[^\s)>\]\"']+")
_BOLD_ITALIC = re.compile(r"(\*\*\*|\*\*|\*|___|__|_)(.+?)\1")
_HTML_TAG = re.compile(r"</?[A-Za-z][^>]*>")
_HEADING = re.compile(r"^(#{1,6})\s+(.*)$")
_BULLET = re.compile(r"^[-*+]\s+(.*)$")
_NUMBERED = re.compile(r"^\d+[.)]\s+(.*)$")
_QUOTE = re.compile(r"^>\s?(.*)$")
_FENCE = re.compile(r"^\s*(```|~~~)(.*)$")
_RULE = re.compile(r"^\s*([-*_])\1{2,}\s*$")
_TABLE_SEP = re.compile(r"^\s*\|?[\s:|-]+\|[\s:|-]*$")


@dataclass(frozen=True)
class SpeechOptions:
    read_code: bool = False
    announce_headings: bool = True
    announce_tables: bool = True
    announce_links: bool = True
    speak_symbols: bool = False


def _split_camel(word: str) -> str:
    return re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", word)


def code_to_speech(code: str, speak_symbols: bool = False) -> str:
    text = code.replace("\t", "    ")
    text = re.sub(r"\b([A-Za-z_][A-Za-z0-9_]*)\b", lambda m: _split_camel(m.group(1)).lower(), text)
    text = text.replace("_", " ")
    if speak_symbols:
        for symbol in sorted(_SYMBOL_WORDS, key=len, reverse=True):
            text = text.replace(symbol, _SYMBOL_WORDS[symbol])
    else:
        text = re.sub(r"[^\w\s.,;:!?'-]", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def _inline_to_speech(text: str, options: SpeechOptions) -> str:
    text = _IMAGE.sub(lambda m: m.group(1) or "image", text)
    text = _INLINE_CODE.sub(lambda m: code_to_speech(m.group(1), options.speak_symbols), text)
    if options.announce_links:
        text = _LINK.sub(lambda m: f"{m.group(1)}, lien", text)
        text = _BARE_URL.sub("lien", text)
    else:
        text = _LINK.sub(lambda m: m.group(1), text)
        text = _BARE_URL.sub("", text)
    text = _BOLD_ITALIC.sub(lambda m: m.group(2), text)
    text = _HTML_TAG.sub("", text)
    text = _EMOJI.sub("", text)
    text = text.replace("`", "")
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def _sentence(text: str) -> str:
    text = text.strip().rstrip(";:")
    if not text:
        return ""
    if text[-1] not in ".!?":
        text += "."
    return text


def _render_list(items: list[str], options: SpeechOptions) -> str:
    rendered = [_inline_to_speech(item, options) for item in items]
    rendered = [item for item in rendered if item]
    if not rendered:
        return ""
    short_items = all(len(item.split()) <= 12 for item in rendered)
    if short_items and len(rendered) <= len(_ORDINALS):
        parts = [f"{_ORDINALS[i]}, {_sentence(item)}" for i, item in enumerate(rendered)]
        return " ".join(parts)
    return " ".join(_sentence(item) for item in rendered)


def _render_table(rows: list[str], options: SpeechOptions) -> str:
    cells: list[list[str]] = []
    for row in rows:
        if _TABLE_SEP.match(row):
            continue
        stripped = row.strip().strip("|")
        if not stripped:
            continue
        cells.append([cell.strip() for cell in stripped.split("|")])
    if not cells:
        return ""
    header = cells[0]
    body = cells[1:]
    parts: list[str] = []
    if options.announce_tables:
        parts.append(f"Tableau, {len(header)} colonnes.")
    for row in body:
        pieces = []
        for index, value in enumerate(row):
            label = header[index] if index < len(header) else ""
            spoken_value = _inline_to_speech(value, options)
            if not spoken_value:
                continue
            if label and options.announce_tables:
                pieces.append(f"{_inline_to_speech(label, options)} : {spoken_value}")
            else:
                pieces.append(spoken_value)
        if pieces:
            parts.append(_sentence(", ".join(pieces)))
    return " ".join(parts)


def markdown_to_speech(markdown: str, options: SpeechOptions | None = None) -> str:
    opts = options or SpeechOptions()
    markdown = strip_spoken_summary(markdown)
    lines = markdown.replace("\r\n", "\n").split("\n")
    blocks: list[str] = []
    index = 0

    while index < len(lines):
        line = lines[index]

        fence = _FENCE.match(line)
        if fence:
            marker = fence.group(1)
            language = fence.group(2).strip().split()
            language_name = language[0] if language else ""
            index += 1
            code_lines: list[str] = []
            while index < len(lines) and not lines[index].strip().startswith(marker):
                code_lines.append(lines[index])
                index += 1
            index += 1
            label = f"Bloc de code {language_name}," if language_name else "Bloc de code,"
            count = len([item for item in code_lines if item.strip()])
            unit = "ligne" if count == 1 else "lignes"
            blocks.append(f"{label} {count} {unit}.")
            if opts.read_code and count:
                blocks.append(_sentence(code_to_speech("\n".join(code_lines), opts.speak_symbols)))
            continue

        if not line.strip():
            index += 1
            continue

        if _RULE.match(line):
            blocks.append(".")
            index += 1
            continue

        heading = _HEADING.match(line)
        if heading:
            title = _inline_to_speech(heading.group(2), opts)
            if title:
                prefix = "Titre : " if opts.announce_headings else ""
                blocks.append(_sentence(prefix + title))
            index += 1
            continue

        if _BULLET.match(line) or _NUMBERED.match(line):
            items: list[str] = []
            while index < len(lines):
                bullet = _BULLET.match(lines[index]) or _NUMBERED.match(lines[index])
                if not bullet:
                    break
                items.append(bullet.group(1))
                index += 1
            rendered = _render_list(items, opts)
            if rendered:
                blocks.append(rendered)
            continue

        if _QUOTE.match(line):
            quoted: list[str] = []
            while index < len(lines):
                quote = _QUOTE.match(lines[index])
                if not quote:
                    break
                quoted.append(quote.group(1))
                index += 1
            body = _inline_to_speech(" ".join(quoted), opts)
            if body:
                blocks.append(_sentence(f"Citation : {body}"))
            continue

        if line.lstrip().startswith("|"):
            rows: list[str] = []
            while index < len(lines) and lines[index].lstrip().startswith("|"):
                rows.append(lines[index])
                index += 1
            rendered = _render_table(rows, opts)
            if rendered:
                blocks.append(rendered)
            continue

        paragraph: list[str] = []
        while index < len(lines):
            current = lines[index]
            if not current.strip():
                break
            if (
                _FENCE.match(current)
                or _HEADING.match(current)
                or _BULLET.match(current)
                or _NUMBERED.match(current)
                or _QUOTE.match(current)
                or current.lstrip().startswith("|")
                or _RULE.match(current)
            ):
                break
            paragraph.append(current)
            index += 1
        body = _inline_to_speech(" ".join(paragraph), opts)
        if body:
            blocks.append(_sentence(body))

    text = " ".join(block for block in blocks if block)
    text = re.sub(r"\.\s*\.", ".", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def plain_to_speech(text: str, options: SpeechOptions | None = None) -> str:
    opts = options or SpeechOptions()
    cleaned = _inline_to_speech(text, opts)
    return _sentence(cleaned)


def _summary_patterns(tag: str = "say") -> tuple[re.Pattern[str], re.Pattern[str]]:
    comment = re.compile(rf"<!--\s*{tag}\s*:\s*(.*?)-->", re.DOTALL | re.IGNORECASE)
    tag_pattern = re.compile(rf"<{tag}>(.*?)</{tag}>", re.DOTALL | re.IGNORECASE)
    return comment, tag_pattern


def extract_spoken_summary(markdown: str, tag: str = "say") -> str | None:
    comment, tag_pattern = _summary_patterns(tag)
    match = comment.search(markdown) or tag_pattern.search(markdown)
    if not match:
        return None
    summary = re.sub(r"\s+", " ", match.group(1)).strip()
    return summary or None


def strip_spoken_summary(markdown: str, tag: str = "say") -> str:
    comment, tag_pattern = _summary_patterns(tag)
    cleaned = tag_pattern.sub("", comment.sub("", markdown))
    return re.sub(r"\n{3,}", "\n\n", cleaned).strip()
