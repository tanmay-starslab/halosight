#!/usr/bin/env python3
"""Wave 57C Automated UI & README Invariant Audit Script (Closes #242).

Pure-stdlib Python 3 static quality guard verifying five repository invariants:
  1. Zero middle dots / bullets ('\\u00b7' / '\\u2022') across ui/src/, ui/index.html,
     portals/unified3d/index.html, README.md, and paper/paper.md.
  2. Zero raw LaTeX `$...$` strings inside canvas `fillText(` calls across
     ui/src/components/*.ts (properly ignoring JavaScript `${...}` template literals).
  3. Every `*Modal.ts` component imported in ui/src/main.ts is instantiated and
     registered with `modalManager.register(`.
  4. Every local relative image/GIF/doc link in README.md resolves to an existing
     file on disk.
  5. `git ls-files ui/node_modules` is strictly empty.
  6. Owner UI rules (ui/src, ui/index.html, portals/unified3d/index.html, portals/shared):
     no raw ASCII math (log10, T_dust, Lsun) in canvas fillText(), no emoji, no gradient
     text, no count badges, no ' | ' separators in UI string literals of ui/src and
     VIEW3D_FILES (shrink-only per-file baseline in scripts/ui_pipe_separator_baseline.json), interactive controls
     >= 24x24 px (WCAG 2.2 SC 2.5.8), and white text on a hardcoded hex background
     >= 4.5:1 (WCAG AA).
  7. One tooltip system: no CSS attr() pseudo-tooltips, SVG <title>, or raw native title=
     (iframe titles and document.title excepted). The 3D page and its viewer files (VIEW3D_FILES)
     use data-tooltip only (no data-tip), and print no fixed grid size or frame rate.
  8. Plain names (owner rule, no buzzwords): no 'Instant', 'Flagship', 'Pro', 'Turbo' or
     'zero-friction' in ui/src string literals, and no title or label ending in 'Studio'
     ('Render Studio' and the Studio tab excepted).

Exits 0 when all checks pass, 1 on any violation.
"""

from __future__ import annotations

import argparse
import glob
import importlib.util
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import List, Tuple

FORBIDDEN_DOTS = ("\u00b7", "\u2022")
UI_SOURCE_EXTS = (".ts", ".tsx", ".js", ".jsx", ".css", ".html")
RAW_LATEX_RE = re.compile(r"\$[^$\n]+\$")
JS_TEMPLATE_EXPR_RE = re.compile(r"\$\{[^}]*\}")
RAW_MATH_UI_RE = re.compile(
    r"(?<![A-Za-z0-9_])(?:log_10|M_sun|cm\^-2|cm\^-3|Mpc\^-3|km\s+s\^-1|erg\s+s\^-1|(?<!\w)s\^-1|yr\^-1)(?![A-Za-z0-9_])"
)
MATH_HELPER_RE = re.compile(
    r"\b(?:formatMathHtml|drawMathText|formatInlineLatexHtml|measureMathText|formatCatalogMassHtml|drawLogAxes|drawPanelFrame|drawLegend)\s*\("
)
LATEX_EXPORT_RE = re.compile(
    r"\\(?:colhead|caption|tablecomments|begin\{|end\{|toprule|midrule|bottomrule|hline|tablehead)"
)
MD_LINK_RE = re.compile(r"!?\[[^\]]*\]\(([^)\s]+)")
HTML_LINK_RE = re.compile(r"""(?:src|srcset|href)=["']([^"']+)["']""")


def check_no_middle_dots(root: Path) -> Tuple[int, List[str]]:
    targets: List[Path] = []
    for rel in (
        "ui/index.html",
        "portals/unified3d/index.html",
        "README.md",
        "paper/paper.md",
    ):
        p = root / rel
        if p.is_file():
            targets.append(p)

    ui_src = root / "ui" / "src"
    if ui_src.is_dir():
        for dirpath, _, filenames in os.walk(ui_src):
            for fname in sorted(filenames):
                if fname.endswith(UI_SOURCE_EXTS):
                    targets.append(Path(dirpath) / fname)

    shared = root / "portals" / "shared"
    shared_files = set(_walk(shared, (".js", ".css", ".html"))) if shared.is_dir() else set()
    targets.extend(shared_files)

    violations: List[str] = []
    for path in sorted(set(targets)):
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        if path in shared_files:
            text = _strip_js_comments(text)
        for lineno, line in enumerate(text.splitlines(), 1):
            for ch in FORBIDDEN_DOTS:
                if ch in line:
                    codepoint = f"U+{ord(ch):04X}"
                    snippet = line.strip()[:100]
                    violations.append(f"{rel}:{lineno}: forbidden {codepoint} in: {snippet}")
                    break
    return len(targets), violations


def check_no_raw_latex_in_filltext(root: Path) -> Tuple[int, List[str]]:
    pattern = str(root / "ui" / "src" / "components" / "*.ts")
    files = sorted(glob.glob(pattern))
    violations: List[str] = []

    for fpath in files:
        path = Path(fpath)
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        for lineno, line in enumerate(text.splitlines(), 1):
            if "fillText(" not in line:
                continue
            # Strip JavaScript template-literal expressions `${...}` so valid strings
            # such as `${val}\u00b0` or `${sign}${mag}` are never misclassified as LaTeX.
            sanitized = JS_TEMPLATE_EXPR_RE.sub("", line)
            match = RAW_LATEX_RE.search(sanitized)
            if match:
                snippet = line.strip()[:110]
                violations.append(
                    f"{rel}:{lineno}: raw LaTeX '{match.group(0)}' inside fillText(): {snippet}"
                )
    return len(files), violations


def _inside_math_helper_call(lines: List[str], idx: int, col: int, max_lookback: int = 12) -> bool:
    """Return True iff (idx, col) sits inside an unclosed MATH_HELPER_RE(...) call."""
    start_idx = max(0, idx - max_lookback)
    prefix = "\n".join(lines[start_idx:idx])
    if prefix:
        prefix += "\n"
    target_offset = len(prefix) + col
    window = prefix + lines[idx][:col]

    for m in MATH_HELPER_RE.finditer(window):
        # Scan from the opening '(' of this helper call to target_offset
        pos = m.end() - 1  # points at '('
        depth = 0
        quote: str | None = None
        escaped = False
        while pos < target_offset:
            ch = window[pos]
            if quote is not None:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == quote:
                    quote = None
            else:
                if ch in ("'", '"', "`"):
                    quote = ch
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0:
                        break
            pos += 1
        if depth > 0:
            return True
    return False


def check_no_raw_math_in_ui_strings(root: Path) -> Tuple[int, List[str]]:
    """Catch raw log_10, M_sun, cm^-2, cm^-3, s^-1, Mpc^-3, yr^-1 in user-visible UI strings.

    Allows:
    - Input strings passed directly inside an open HaloSight math formatter call
      (formatMathHtml, drawMathText, formatInlineLatexHtml, measureMathText,
      formatCatalogMassHtml, drawLogAxes, drawPanelFrame, drawLegend).
    - AskChatDrawer.ts knowledge-base text (rendered through formatInlineLatexHtml).
    - LaTeX table export lines and Python code snippet strings.
    - Pure comments and unit test files under __tests__/.
    """
    ui_src = root / "ui" / "src"
    if not ui_src.is_dir():
        return 0, ["ui/src not found"]

    targets: List[Path] = []
    for dirpath, _, filenames in os.walk(ui_src):
        if "__tests__" in dirpath:
            continue
        for fname in sorted(filenames):
            if fname.endswith((".ts", ".tsx", ".html")) and fname not in (
                "mathFormat.ts",
                "AskChatDrawer.ts",
            ):
                targets.append(Path(dirpath) / fname)

    violations: List[str] = []
    for path in targets:
        rel = path.relative_to(root).as_posix()
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        for idx, line in enumerate(lines):
            stripped = line.strip()
            if stripped.startswith(("//", "*", "/*")):
                continue
            if "pythonSnippet" in line or "pythonCode" in line:
                continue
            if LATEX_EXPORT_RE.search(line):
                continue
            code_part = re.sub(r"(?<!:)//.*$", "", line)
            for match in RAW_MATH_UI_RE.finditer(code_part):
                # Allow only when the token actually sits inside an open math helper call
                if (
                    "fillText(" not in line
                    and ".textContent" not in line
                    and "data-tip" not in line
                    and _inside_math_helper_call(lines, idx, match.start())
                ):
                    continue
                # Also allow a local label variable immediately passed to drawMathText on next 3 lines
                assign_window = "\n".join(lines[max(0, idx - 3) : idx + 1])
                fwd_window = "\n".join(lines[idx : min(len(lines), idx + 4)])
                var_matches = list(re.finditer(r"\b(?:const|let)\s+(\w+)\s*=", assign_window))
                if (
                    var_matches
                    and "fillText(" not in line
                    and ".textContent" not in line
                    and "data-tip" not in line
                ):
                    var_name = var_matches[-1].group(1)
                    if re.search(rf"drawMathText\([^;]*\b{re.escape(var_name)}\b", fwd_window):
                        continue
                violations.append(
                    f"{rel}:{idx + 1}: raw math token '{match.group(0)}' in UI string: {stripped[:110]}"
                )
                break
    return len(targets), violations


def _walk(base: Path, exts: Tuple[str, ...]) -> List[Path]:
    out: List[Path] = []
    for dirpath, _, filenames in os.walk(base):
        if "__tests__" in dirpath or "node_modules" in dirpath:
            continue
        out.extend(Path(dirpath) / f for f in sorted(filenames) if f.endswith(exts))
    return out


def _strip_js_comments(text: str) -> str:
    """Blank /* */ and // comments, keeping line numbers (skips '://' in URLs)."""
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.DOTALL)
    return re.sub(r"(?<![:\\])//.*$", "", text, flags=re.MULTILINE)


def _owner_rule_targets(root: Path) -> List[Path]:
    targets = [root / rel for rel in ("ui/index.html", "portals/unified3d/index.html") if (root / rel).is_file()]
    for base in (root / "ui" / "src", root / "portals" / "shared"):
        if base.is_dir():
            targets.extend(_walk(base, UI_SOURCE_EXTS))
    return targets


JS_STRING_RE = re.compile(r"""'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`""")
# ASCII math spellings that drawMathText typesets but fillText prints literally.
ASCII_MATH_RE = re.compile(r"(?<![A-Za-z0-9_\\])(?:log10|[A-Za-z]+_[A-Za-z]+|Lsun|Msun|Zsun)(?![A-Za-z0-9_])")


def check_no_ascii_math_in_filltext(root: Path) -> Tuple[int, List[str]]:
    """String literals drawn by ctx.fillText() must not hold log10 / X_sub / Lsun spellings."""
    ui_src = root / "ui" / "src"
    files = _walk(ui_src, (".ts", ".tsx", ".js")) if ui_src.is_dir() else []
    violations: List[str] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        for idx, line in enumerate(lines):
            if "fillText(" not in line:
                continue
            arg = line.split("fillText(", 1)[1]
            if not arg.strip() and idx + 1 < len(lines):
                arg = lines[idx + 1]  # multi-line call: first argument on the next line
            arg = JS_TEMPLATE_EXPR_RE.sub("", arg)
            for lit in JS_STRING_RE.finditer(arg):
                if re.search(r"[!=]==?\s*$", arg[: lit.start()]):
                    continue  # comparison operand, not drawn text
                m = ASCII_MATH_RE.search(lit.group(0))
                if m:
                    violations.append(
                        f"{rel}:{idx + 1}: raw ASCII math '{m.group(0)}' in fillText(); use drawMathText(): {line.strip()[:100]}"
                    )
                    break
    return len(files), violations


EMOJI_RE = re.compile("[\U0001F300-\U0001FAFF☀-➿]")
EMOJI_ALLOWED = {"☉", "★", "✓", "✕"}  # sun and star (astronomy), check and close glyphs


def check_no_emoji(root: Path) -> Tuple[int, List[str]]:
    targets = _owner_rule_targets(root)
    violations: List[str] = []
    for path in targets:
        rel = path.relative_to(root).as_posix()
        for lineno, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            hit = next((c for c in EMOJI_RE.findall(line) if c not in EMOJI_ALLOWED), None)
            if hit:
                violations.append(f"{rel}:{lineno}: emoji U+{ord(hit):04X} in: {line.strip()[:100]}")
    return len(targets), violations


GRADIENT_TEXT_RE = re.compile(r"background-clip\s*:\s*text|-webkit-text-fill-color|WebkitTextFillColor|backgroundClip\s*=\s*['\"]text")


def check_no_gradient_text(root: Path) -> Tuple[int, List[str]]:
    targets = _owner_rule_targets(root)
    violations: List[str] = []
    for path in targets:
        rel = path.relative_to(root).as_posix()
        for lineno, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if GRADIENT_TEXT_RE.search(line):
                violations.append(f"{rel}:{lineno}: gradient text in: {line.strip()[:100]}")
    return len(targets), violations


COUNT_BADGE_RES = (
    # <span class="...badge...">${n} runs</span>
    re.compile(r"""class=["'][^"']*badge[^"']*["'][^>]*>\s*\$\{[^}]*(?:[Cc]ount|\.length)\b"""),
    # badgeEl.textContent = String(count)
    re.compile(r"[Bb]adge\w*\.textContent\s*=\s*String\("),
    # tab or pill count: <span class="labs-hub-tab-count">${count}</span> or a "0" placeholder.
    # shortcut: skips `hidden` until-nonzero status counts (StatusBar activity, TopHeader macros);
    # drop the lookahead once those are redesigned.
    re.compile(r"""class=["'][^"']*-count["'](?![^>]*\bhidden\b)[^>]*>\s*(?:\$\{|\d+\s*<)"""),
    # count inside a button label: <button ...>Toolkits (${n})</button>, btn.textContent = `Toolkits (${n})`
    re.compile(
        r"""(?:<button\b[^>]*>[^<]*|(?:Btn|Button)\.textContent\s*=\s*`[^`]*)"""
        r"""\(\$\{[^}]*(?:\.length|\.size|[Cc]ount|[Tt]otal)[^}]*\}\)"""
    ),
)


def check_no_count_badges(root: Path) -> Tuple[int, List[str]]:
    ui_src = root / "ui" / "src"
    files = _walk(ui_src, (".ts", ".tsx", ".js", ".html")) if ui_src.is_dir() else []
    violations: List[str] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        for lineno, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if any(r.search(line) for r in COUNT_BADGE_RES):
                violations.append(f"{rel}:{lineno}: count badge in: {line.strip()[:100]}")
    return len(files), violations


# 'SF Pro' is Apple's system font; 'Turbo' alone is the Turbo colormap (Mikhailov 2019).
BUZZWORD_RE = re.compile(r"\b(?:Instant|Flagship|Pro|Turbo|[Zz]ero-[Ff]riction)\b(?<!SF Pro)")
BUZZWORD_ALLOWED_LITERALS = {"'Turbo'"}
# A label ending in "Studio": the word before a closing quote, tag, '(', '…' or ')}'.
# Excepted: the owner's "Render Studio" and the third-party FIRE Studio (firestudio) package name.
TRAILING_STUDIO_RE = re.compile(r"(?<!Render)(?<!Render&nbsp;)(?<!FIRE) Studio(?=\s*(?:['\"`<(…]|\)\}|$))")


def check_plain_names(root: Path) -> Tuple[int, List[str]]:
    """No marketing words or '... Studio' titles in ui/src string literals (comments and tests skipped)."""
    ui_src = root / "ui" / "src"
    files = [
        p
        for p in (_walk(ui_src, (".ts", ".tsx", ".js", ".html")) if ui_src.is_dir() else [])
        if "__tests__" not in p.parts and ".test." not in p.name
    ]
    violations: List[str] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        text = _strip_js_comments(path.read_text(encoding="utf-8", errors="replace"))
        for lit in JS_STRING_RE.finditer(text):
            # Blank HTML comments inside template literals, keeping offsets.
            s = re.sub(r"<!--.*?-->", lambda c: " " * len(c.group(0)), lit.group(0), flags=re.DOTALL)
            if s in BUZZWORD_ALLOWED_LITERALS:
                continue
            for rx, what in ((BUZZWORD_RE, "buzzword"), (TRAILING_STUDIO_RE, "'Studio' suffix")):
                m = rx.search(s)
                if m:
                    line = text.count("\n", 0, lit.start() + m.start()) + 1
                    snippet = s[max(0, m.start() - 50) : m.end() + 10].replace("\n", " ").strip()
                    violations.append(f"{rel}:{line}: {what} '{m.group(0).strip()}' in: {snippet}")
    return len(files), violations


CSS_RULE_RE = re.compile(r"([^{}]+)\{([^{}]*)\}")
# Embedded CSS in .ts templates: anchor on a control-like class/element so JS braces never match.
TS_CONTROL_RULE_RE = re.compile(
    r"((?:\.[\w-]*(?:btn|button|toggle|trigger|close|select|input)[\w-]*|button|select|input)"
    r"(?:\s+button|\s+select|\s+input)?(?:[:\[][^{};]*)?)\s*\{([^{}]*)\}"
)
# Style blocks assigned in .ts files (`style.textContent = \`...\`` or `<style>...</style>`).
TS_STYLE_BLOCK_RE = re.compile(
    r"(?:style\.textContent\s*=\s*`|<style\b[^>]*>)([\s\S]*?)(?:`;|</style>)",
    re.MULTILINE,
)
# <button|select|input style="height:22px"> or class="...btn..." style="height:22px"
INLINE_BTN_HEIGHT_RE = re.compile(
    r"""(?:<(?:button|select|input)\b(?![^>]*\btype=["']?(?:hidden|checkbox|radio)\b)|class=["'][^"']*(?:btn|button)[^"']*["'])[^>]*style=["'][^"']*(?<![\w-])(?:max-)?(?:height|width)\s*:\s*([\d.]+)px"""
)
BTN_SELECTOR_RE = re.compile(
    r"(?:btn|button|-toggle|-trigger|-close|\.close|-pill|-chip|-del|-switch|-range|-slider|select|input|#more-below)\b(?![\w-])"
    r"|\[role=.?(?:button|tab|menuitem|switch)\]"
)
NON_TARGET_SELECTOR_RE = re.compile(
    r"::(?:before|after|-webkit-slider-|-moz-range-)"
    r"|(?:\s|>|^)(?:svg|img|span|i|path)\b\s*$"
    r"|input\[type=['\"]?(?:checkbox|radio|hidden)['\"]?\]"
    r"|\.tg\s+input\b"
    r"|(?:meta|cache|status|count|progress|cat|cc|sb|el|field|anomaly)-(?:pill|chip)\b"
)
MIN_TARGET_PX = 24.0  # WCAG 2.2 SC 2.5.8 Target Size (Minimum)


def _px(decl: str, prop: str) -> float | None:
    m = re.search(rf"(?<![\w-]){prop}\s*:\s*([\d.]+)px", decl)
    return float(m.group(1)) if m else None


def _undersized(decl: str) -> str | None:
    mh = _px(decl, "min-height")
    if not (mh and mh >= MIN_TARGET_PX):
        for prop in ("height", "max-height"):
            val = _px(decl, prop)
            if val is not None and val < MIN_TARGET_PX:
                return f"{prop} {val:g}px"
    mw = _px(decl, "min-width")
    if not (mw and mw >= MIN_TARGET_PX):
        for prop in ("width", "max-width"):
            val = _px(decl, prop)
            if val is not None and val < MIN_TARGET_PX:
                return f"{prop} {val:g}px"
    return None


def _is_interactive_control_selector(selector_group: str) -> bool:
    for part in selector_group.split(","):
        part = part.strip()
        if not part:
            continue
        if NON_TARGET_SELECTOR_RE.search(part):
            continue
        last = part.split()[-1]
        if BTN_SELECTOR_RE.search(last) or BTN_SELECTOR_RE.search(part.split(":", 1)[0].split(">")[-1]):
            return True
    return False


HTML_STYLE_BLOCK_RE = re.compile(r"<style\b[^>]*>(.*?)</style>", re.DOTALL | re.IGNORECASE)
HTML_HEAD_BLOCK_RE = re.compile(r"<head\b[^>]*>.*?</head>", re.DOTALL | re.IGNORECASE)


def _strip_css_comments_keep_lines(text: str) -> str:
    return re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.DOTALL)


def _walk_portal_files(root: Path, exts: Tuple[str, ...]) -> List[Path]:
    files: List[Path] = []
    portals_dir = root / "portals"
    if portals_dir.is_dir():
        for dirpath, dirnames, filenames in os.walk(portals_dir):
            dirnames[:] = [d for d in dirnames if d not in ("__tests__", "node_modules", "vendor", "data")]
            files.extend(Path(dirpath) / f for f in sorted(filenames) if f.endswith(exts))
    return files


def _check_css_target_size_blob(
    rel: str,
    css_text: str,
    violations: List[str],
    seen: set[str],
    base_line: int = 0,
) -> None:
    for m in CSS_RULE_RE.finditer(css_text):
        sel = m.group(1)
        if not _is_interactive_control_selector(sel):
            continue
        bad = _undersized(m.group(2))
        if bad:
            line = base_line + css_text.count("\n", 0, m.end(1) - len(sel.lstrip())) + 1
            msg = f"{rel}:{line}: {sel.strip()[:70]} {bad} < 24px"
            if msg not in seen:
                seen.add(msg)
                violations.append(msg)


def _check_inline_target_size(
    rel: str,
    text: str,
    violations: List[str],
    seen: set[str],
) -> None:
    for m in INLINE_BTN_HEIGHT_RE.finditer(text):
        if float(m.group(1)) < MIN_TARGET_PX:
            line = text.count("\n", 0, m.start()) + 1
            msg = f"{rel}:{line}: inline control height {m.group(1)}px < 24px"
            if msg not in seen:
                seen.add(msg)
                violations.append(msg)


def check_target_size(root: Path) -> Tuple[int, List[str]]:
    """Interactive controls must not declare a fixed height/max-height under 24 px (ui/src, ui/index.html, portals/)."""
    files: List[Path] = []
    ui_src = root / "ui" / "src"
    if ui_src.is_dir():
        files.extend(_walk(ui_src, (".css", ".ts")))
    ui_index = root / "ui" / "index.html"
    if ui_index.is_file():
        files.append(ui_index)
    files.extend(_walk_portal_files(root, (".css", ".html")))

    violations: List[str] = []
    seen: set[str] = set()
    for path in files:
        rel = path.relative_to(root).as_posix()
        raw_text = path.read_text(encoding="utf-8", errors="replace")
        if path.suffix == ".css":
            text = _strip_css_comments_keep_lines(raw_text)
            _check_css_target_size_blob(rel, text, violations, seen)
        elif path.suffix == ".html":
            _check_inline_target_size(rel, raw_text, violations, seen)
            for block_m in HTML_STYLE_BLOCK_RE.finditer(raw_text):
                base_line = raw_text.count("\n", 0, block_m.start(1))
                css_text = _strip_css_comments_keep_lines(block_m.group(1))
                _check_css_target_size_blob(rel, css_text, violations, seen, base_line=base_line)
        else:
            text = _strip_css_comments_keep_lines(raw_text)
            _check_inline_target_size(rel, text, violations, seen)
            style_spans: List[Tuple[int, int]] = []
            for block_m in TS_STYLE_BLOCK_RE.finditer(text):
                style_spans.append((block_m.start(1), block_m.end(1)))
                base_line = text.count("\n", 0, block_m.start(1))
                _check_css_target_size_blob(rel, block_m.group(1), violations, seen, base_line=base_line)
            for m in TS_CONTROL_RULE_RE.finditer(text):
                if any(s <= m.start() < e for s, e in style_spans):
                    continue
                sel = m.group(1)
                if NON_TARGET_SELECTOR_RE.search(sel):
                    continue
                bad = _undersized(m.group(2))
                if bad:
                    line = text.count("\n", 0, m.start()) + 1
                    msg = f"{rel}:{line}: {sel.strip()[:70]} {bad} < 24px"
                    if msg not in seen:
                        seen.add(msg)
                        violations.append(msg)
    return len(files), violations


HEX_COLOR = r"#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b"
RGB_COLOR_RE = re.compile(
    r"^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$",
    re.IGNORECASE,
)
VAR_EXPR_RE = re.compile(r"^var\(\s*(--[\w-]+)(?:\s*,\s*(.+))?\s*\)$")
CSS_VAR_DECL_RE = re.compile(r"(--[\w-]+)\s*:\s*([^;{}]+);")


def _parse_rgb_color(
    raw: str,
    vars_map: dict[str, str] | None = None,
    depth: int = 0,
) -> Tuple[float, float, float] | None:
    if depth > 6:
        return None
    val = re.sub(r"\s*!important\s*$", "", raw.strip(), flags=re.IGNORECASE).strip()
    if not val:
        return None
    var_m = VAR_EXPR_RE.match(val)
    if var_m:
        name, fallback = var_m.group(1), var_m.group(2)
        if vars_map and name in vars_map:
            resolved = _parse_rgb_color(vars_map[name], vars_map, depth + 1)
            if resolved is not None:
                return resolved
        if fallback:
            return _parse_rgb_color(fallback, vars_map, depth + 1)
        return None
    if re.fullmatch(HEX_COLOR, val):
        h = val.lstrip("#")
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        return (float(int(h[0:2], 16)), float(int(h[2:4], 16)), float(int(h[4:6], 16)))
    rgb_m = RGB_COLOR_RE.match(val)
    if rgb_m:
        alpha = float(rgb_m.group(4)) if rgb_m.group(4) is not None else 1.0
        if alpha < 0.99:
            return None
        return (float(rgb_m.group(1)), float(rgb_m.group(2)), float(rgb_m.group(3)))
    lower = val.lower()
    if lower == "white":
        return (255.0, 255.0, 255.0)
    if lower == "black":
        return (0.0, 0.0, 0.0)
    return None


def _rel_luminance(color: str | Tuple[float, float, float]) -> float:
    if isinstance(color, tuple):
        chans = [c / 255.0 for c in color]
    else:
        h = color.lstrip("#")
        if len(h) == 3:
            h = "".join(c * 2 for c in h)
        chans = [int(h[i : i + 2], 16) / 255.0 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4 for c in chans]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def contrast_ratio(a: str | Tuple[float, float, float], b: str | Tuple[float, float, float]) -> float:
    la, lb = _rel_luminance(a), _rel_luminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def _extract_theme_vars(css_text: str) -> Tuple[dict[str, str], dict[str, str]]:
    dark_vars: dict[str, str] = {}
    light_vars: dict[str, str] = {}
    for m in CSS_RULE_RE.finditer(css_text):
        sel = " ".join(m.group(1).split())
        decls = {vm.group(1): vm.group(2).strip() for vm in CSS_VAR_DECL_RE.finditer(m.group(2))}
        if not decls:
            continue
        if ":root" in sel and "data-theme" not in sel:
            dark_vars.update(decls)
            light_vars.update(decls)
        if "data-theme='dark'" in sel or 'data-theme="dark"' in sel:
            dark_vars.update(decls)
        if "data-theme='light'" in sel or 'data-theme="light"' in sel:
            light_vars.update(decls)
    return dark_vars, light_vars


def _strip_theme_prefix(sel: str) -> str:
    return re.sub(r"(?::root)?\[data-theme=['\"](?:light|dark)['\"]\]\s*", "", sel).strip()


def _check_css_contrast_blob(
    rel: str,
    css_text: str,
    base_dark_vars: dict[str, str],
    base_light_vars: dict[str, str],
    base_line: int = 0,
) -> List[str]:
    fg_re = re.compile(r"(?<![\w-])color\s*:\s*([^;{}]+);")
    bg_re = re.compile(r"(?<![\w-])background(?:-color)?\s*:\s*([^;{}]+);")
    local_dark, local_light = _extract_theme_vars(css_text)
    dark_vars = {**base_dark_vars, **local_dark}
    light_vars = {**base_light_vars, **local_light}

    rules: List[Tuple[int, str, str | None, str | None]] = []
    for m in CSS_RULE_RE.finditer(css_text):
        sel = " ".join(m.group(1).split())
        body = m.group(2)
        fg_m, bg_m = fg_re.search(body), bg_re.search(body)
        fg_val = fg_m.group(1).strip() if fg_m else None
        bg_val = bg_m.group(1).strip() if bg_m else None
        if fg_val or bg_val:
            line = base_line + css_text.count("\n", 0, m.end(1) - len(m.group(1).lstrip())) + 1
            rules.append((line, sel, fg_val, bg_val))

    light_overrides: dict[str, Tuple[str | None, str | None]] = {}
    for _, sel, fg_val, bg_val in rules:
        if "data-theme='light'" in sel or 'data-theme="light"' in sel:
            for part in sel.split(","):
                norm = _strip_theme_prefix(part)
                if norm:
                    prev_fg, prev_bg = light_overrides.get(norm, (None, None))
                    light_overrides[norm] = (fg_val or prev_fg, bg_val or prev_bg)

    violations: List[str] = []
    for line, sel, fg_raw, bg_raw in rules:
        if not (fg_raw and bg_raw):
            continue
        is_light = "data-theme='light'" in sel or 'data-theme="light"' in sel
        is_dark = "data-theme='dark'" in sel or 'data-theme="dark"' in sel
        themes = (
            [("light", light_vars)]
            if is_light
            else ([("dark", dark_vars)] if is_dark else [("dark", dark_vars), ("light", light_vars)])
        )
        for theme_name, vmap in themes:
            eff_fg_raw, eff_bg_raw = fg_raw, bg_raw
            if theme_name == "light" and not is_light:
                # Merge any [data-theme='light'] override for the same selector in this file
                base_parts = [p.strip() for p in sel.split(",") if p.strip()]
                matched = next((light_overrides[p] for p in base_parts if p in light_overrides), None)
                if matched:
                    eff_fg_raw = matched[0] or fg_raw
                    eff_bg_raw = matched[1] or bg_raw
            fg_rgb = _parse_rgb_color(eff_fg_raw, vmap)
            bg_rgb = _parse_rgb_color(eff_bg_raw, vmap)
            if fg_rgb is not None and bg_rgb is not None:
                ratio = contrast_ratio(fg_rgb, bg_rgb)
                if ratio < 4.5:
                    violations.append(
                        f"{rel}:{line}: [{theme_name}] {sel[:60]} {eff_fg_raw} on {eff_bg_raw} is {ratio:.2f}:1 < 4.5:1"
                    )
    return violations


def check_hex_text_contrast(root: Path) -> Tuple[int, List[str]]:
    """CSS rules with color + background (hex, rgb/rgba, or var(--...)) must reach 4.5:1 in dark & light themes."""
    studio_css = root / "ui" / "src" / "styles" / "studio.css"
    base_dark_vars: dict[str, str] = {}
    base_light_vars: dict[str, str] = {}
    if studio_css.is_file():
        base_dark_vars, base_light_vars = _extract_theme_vars(
            _strip_css_comments_keep_lines(studio_css.read_text(encoding="utf-8", errors="replace"))
        )

    files: List[Path] = []
    styles = root / "ui" / "src" / "styles"
    if styles.is_dir():
        files.extend(_walk(styles, (".css",)))
    ui_src = root / "ui" / "src"
    if ui_src.is_dir():
        files.extend(_walk(ui_src, (".ts",)))
    ui_index = root / "ui" / "index.html"
    if ui_index.is_file():
        files.append(ui_index)
    files.extend(_walk_portal_files(root, (".css", ".html")))

    inline_style_re = re.compile(r"""style=["']([^"']+)["']""")
    inline_fg_re = re.compile(r"(?<![\w-])color\s*:\s*([^;\"']+)")
    inline_bg_re = re.compile(r"(?<![\w-])background(?:-color)?\s*:\s*([^;\"']+)")

    def _scan_inline_contrast(
        rel: str,
        raw_text: str,
        dark_vmap: dict[str, str],
        light_vmap: dict[str, str],
    ) -> None:
        for st_m in inline_style_re.finditer(raw_text):
            decl = st_m.group(1)
            fg_m, bg_m = inline_fg_re.search(decl), inline_bg_re.search(decl)
            if not (fg_m and bg_m):
                continue
            line = raw_text.count("\n", 0, st_m.start()) + 1
            for theme_name, vmap in (("dark", dark_vmap), ("light", light_vmap)):
                fg_rgb = _parse_rgb_color(fg_m.group(1), vmap)
                bg_rgb = _parse_rgb_color(bg_m.group(1), vmap)
                if fg_rgb is not None and bg_rgb is not None:
                    ratio = contrast_ratio(fg_rgb, bg_rgb)
                    if ratio < 4.5:
                        violations.append(
                            f"{rel}:{line}: [{theme_name}] inline style {fg_m.group(1).strip()} on {bg_m.group(1).strip()} is {ratio:.2f}:1 < 4.5:1"
                        )

    violations: List[str] = []
    for path in sorted(set(files)):
        rel = path.relative_to(root).as_posix()
        raw_text = path.read_text(encoding="utf-8", errors="replace")
        if path.suffix == ".css":
            text = _strip_css_comments_keep_lines(raw_text)
            violations.extend(_check_css_contrast_blob(rel, text, base_dark_vars, base_light_vars))
        elif path.suffix == ".html":
            file_dark = dict(base_dark_vars)
            file_light = dict(base_light_vars)
            for block_m in HTML_STYLE_BLOCK_RE.finditer(raw_text):
                base_line = raw_text.count("\n", 0, block_m.start(1))
                css_text = _strip_css_comments_keep_lines(block_m.group(1))
                local_dark, local_light = _extract_theme_vars(css_text)
                file_dark.update(local_dark)
                file_light.update(local_light)
                violations.extend(
                    _check_css_contrast_blob(
                        rel, css_text, file_dark, file_light, base_line=base_line
                    )
                )
            _scan_inline_contrast(rel, raw_text, file_dark, file_light)
        else:
            text = _strip_css_comments_keep_lines(raw_text)
            for block_m in TS_STYLE_BLOCK_RE.finditer(text):
                base_line = text.count("\n", 0, block_m.start(1))
                violations.extend(
                    _check_css_contrast_blob(
                        rel, block_m.group(1), base_dark_vars, base_light_vars, base_line=base_line
                    )
                )
            _scan_inline_contrast(rel, text, base_dark_vars, base_light_vars)
    return len(set(files)), violations


def check_modal_registration_parity(root: Path) -> Tuple[int, List[str]]:
    main_ts_path = root / "ui" / "src" / "main.ts"
    if not main_ts_path.is_file():
        return 0, ["ui/src/main.ts not found"]

    content = main_ts_path.read_text(encoding="utf-8", errors="replace")

    import_re = re.compile(
        r"""import\s+\{([^}]+)\}\s+from\s+["']([^"']*Modal(?:\.ts)?)["']""",
        re.MULTILINE,
    )
    imported_modals: List[Tuple[str, str]] = []
    for match in import_re.finditer(content):
        names_blob, module_path = match.group(1), match.group(2)
        for raw_name in names_blob.split(","):
            name = raw_name.strip()
            if not name or name.startswith("type "):
                continue
            # Handle optional `as Alias`
            if " as " in name:
                name = name.split(" as ", 1)[1].strip()
            # Only audit PascalCase modal classes (skip helper functions like `createLazyModal`)
            if name.endswith("Modal") and name[0].isupper():
                imported_modals.append((name, module_path))

    # Map class name -> variable name(s) instantiated via `const foo = new FooModal(`
    inst_re = re.compile(r"""\b(?:const|let|var)\s+(\w+)\s*=\s*new\s+(\w+Modal)\b""")
    class_to_vars: dict[str, List[str]] = {}
    for match in inst_re.finditer(content):
        var_name, cls_name = match.group(1), match.group(2)
        class_to_vars.setdefault(cls_name, []).append(var_name)

    violations: List[str] = []
    for cls_name, module_path in imported_modals:
        var_names = class_to_vars.get(cls_name, [])
        if not var_names:
            violations.append(
                f"ui/src/main.ts: imported {cls_name} ({module_path}) is never instantiated"
            )
            continue
        registered = False
        for var_name in var_names:
            reg_re = re.compile(
                rf"modalManager\.register\([^;]*\b{re.escape(var_name)}\b",
                re.DOTALL,
            )
            if reg_re.search(content):
                registered = True
                break
        if not registered:
            violations.append(
                f"ui/src/main.ts: {cls_name} (var {', '.join(var_names)}) is not registered via modalManager.register("
            )

    # Dynamic code-split modals: every `import('./components/FooModal')` in ui/src/main.ts
    # must be registered synchronously through `createLazyModal(...)` (which invokes modalManager.register).
    dyn_import_re = re.compile(r"""import\(\s*["']([^"']*Modal(?:\.ts)?)["']\s*\)""")
    dynamic_modal_paths = dyn_import_re.findall(content)
    if dynamic_modal_paths:
        lazy_helper_path = root / "ui" / "src" / "lib" / "lazyModal.ts"
        if not lazy_helper_path.is_file():
            violations.append(
                "ui/src/main.ts uses dynamic modal imports but ui/src/lib/lazyModal.ts is missing"
            )
        else:
            helper_text = lazy_helper_path.read_text(encoding="utf-8", errors="replace")
            if "modalManager.register(" not in helper_text:
                violations.append(
                    "ui/src/lib/lazyModal.ts does not call modalManager.register("
                )

        # Verify every dynamic modal import sits inside a `createLazyModal(` call
        lazy_call_paths = set(
            re.findall(
                r"""createLazyModal\s*(?:<[^>]*>)?\s*\([^;]*?import\(\s*["']([^"']*Modal(?:\.ts)?)["']\s*\)""",
                content,
                re.DOTALL,
            )
        )
        for mod_path in dynamic_modal_paths:
            if mod_path not in lazy_call_paths:
                violations.append(
                    f"ui/src/main.ts: dynamic import('{mod_path}') is not registered via createLazyModal("
                )
            resolved_ts = (root / "ui" / "src" / mod_path).with_suffix(".ts")
            if not resolved_ts.is_file():
                violations.append(
                    f"ui/src/main.ts: dynamic import('{mod_path}') target {resolved_ts.relative_to(root).as_posix()} does not exist"
                )

    total_checked = len(imported_modals) + len(dynamic_modal_paths)
    return total_checked, violations


def check_readme_relative_links(root: Path) -> Tuple[int, List[str]]:
    readme_path = root / "README.md"
    if not readme_path.is_file():
        return 0, ["README.md not found"]

    text = readme_path.read_text(encoding="utf-8", errors="replace")
    raw_links = MD_LINK_RE.findall(text) + HTML_LINK_RE.findall(text)

    checked = 0
    violations: List[str] = []
    for link in raw_links:
        if link.startswith(("http://", "https://", "mailto:", "data:", "#")):
            continue
        clean = link.split("#", 1)[0].split("?", 1)[0].strip()
        if not clean:
            continue
        checked += 1
        target = (root / clean).resolve()
        if not target.exists():
            violations.append(f"README.md: broken relative link '{link}'")

    return checked, violations


# A CSS pseudo-element that prints a tooltip attribute is a second tooltip next to the unified engine.
PSEUDO_TOOLTIP_RE = re.compile(
    r"content\s*:\s*attr\(\s*(?:data-tooltip|data-tip|data-tip-title|data-cgs-title|title|aria-label)\s*\)",
    re.IGNORECASE,
)
# SVG <title> children show a native tooltip that the engine's title promotion cannot strip.
SVG_TITLE_RE = re.compile(r"<title>|createElementNS\([^)]*['\"]title['\"]")
# Surfaces where the unified tooltip engine runs (ui/src/lib/unifiedTooltip.ts and its standalone
# bundle portals/shared/js/unifiedTooltip.js loaded by unified3d, local3d, portals, and learn).
TOOLTIP_SURFACE_DIRS = (
    "ui/src",
    "portals/unified3d",
    "portals/local3d",
    "portals/shared",
    "portals/cgm",
    "portals/icm",
    "portals/igm",
    "portals/ism",
    "portals/learn",
)


def check_single_tooltip_system(root: Path) -> Tuple[int, List[str]]:
    targets = [root / "ui" / "index.html"]
    for rel in TOOLTIP_SURFACE_DIRS:
        base = root / rel
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d not in ("__tests__", "data", "node_modules", "vendor")]
            targets += [Path(dirpath) / f for f in sorted(filenames) if f.endswith(UI_SOURCE_EXTS)]
    violations: List[str] = []
    if (root / "portals" / "shared" / "js" / "tips.js").exists():
        violations.append("portals/shared/js/tips.js: legacy tooltip engine must stay removed")
    checked = 0
    for path in targets:
        if not path.is_file():
            continue
        checked += 1
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        # A document <title> inside an HTML <head>...</head> is not a tooltip; preserve line offsets.
        scan_text = (
            HTML_HEAD_BLOCK_RE.sub(lambda m: "\n" * m.group(0).count("\n"), text)
            if path.suffix == ".html"
            else text
        )
        lines = scan_text.splitlines()
        for lineno, line in enumerate(lines, 1):
            if PSEUDO_TOOLTIP_RE.search(line):
                violations.append(f"{rel}:{lineno}: CSS attr() pseudo-tooltip duplicates the unified tooltip")
            # A document <title> inside a JS/TS `<head>...` template literal is not a tooltip
            in_head = any("<head" in prev or "<meta" in prev for prev in lines[max(0, lineno - 6):lineno - 1])
            if SVG_TITLE_RE.search(line) and not in_head:
                violations.append(f"{rel}:{lineno}: SVG <title> shows a native tooltip; use data-tooltip on the control")
    return checked, violations


# Raw native titles: <x title="..">, el.title = .., setAttribute('title', ..). The engine promotes them at
# runtime, but only data-tooltip is the house vocabulary. Exceptions: an <iframe> title is its accessible
# name, document.title is the window title, and two non-DOM objects carry a .title field.
RAW_TITLE_ATTR_RE = re.compile(r"(?<=[\s'\"`])title=[\"'`$]")
# receiver may end in ] ) or ! (els[i].title, (el as HTMLElement).title, qs()!.title)
RAW_TITLE_PROP_RE = re.compile(
    r"([\w.\])!]+)\.title\s*=(?!=)|\[\s*['\"]title['\"]\s*\]\s*=(?!=)|setAttribute\(\s*['\"]title['\"]"
)
RAW_TITLE_PROP_ALLOWED = {"document", "frame", "iframe", "this.draftBundle", "this.state"}


def check_no_raw_title(root: Path) -> Tuple[int, List[str]]:
    targets = [root / "ui" / "index.html"]
    for rel in TOOLTIP_SURFACE_DIRS:
        base = root / rel
        if base.is_dir():
            targets += _walk(base, (".ts", ".tsx", ".js", ".jsx", ".html"))
    violations: List[str] = []
    checked = 0
    for path in targets:
        if not path.is_file():
            continue
        checked += 1
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        if path.suffix != ".html":
            text = _strip_js_comments(text)
        for m in RAW_TITLE_ATTR_RE.finditer(text):
            if text[text.rfind("<", 0, m.start()):][:7].lower() == "<iframe":
                continue
            line = text.count("\n", 0, m.start()) + 1
            violations.append(f"{rel}:{line}: raw title= attribute; use data-tooltip")
        for m in RAW_TITLE_PROP_RE.finditer(text):
            if m.group(1) in RAW_TITLE_PROP_ALLOWED:
                continue
            line = text.count("\n", 0, m.start()) + 1
            violations.append(f"{rel}:{line}: raw .title assignment; use dataset.tooltip")
    return checked, violations


# A `/` after one of these (or a keyword) starts a regex literal, otherwise it is division.
_REGEX_PREV_CHARS = set("(,=:[!&|?{};+-*%<>~^")
# Markdown table row: text opens with `|`, directly or on a new line (a bare ' | ' join is not one).
_TABLE_ROW_RE = re.compile(r"\||[ \t]*\n\s*\|")
_REGEX_PREV_WORDS = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw"}


def _js_string_parts(text: str):
    """Yield (line, text, is_table) for every string literal and template-literal text chunk.

    is_table marks a literal whose text starts with `|` (a Markdown table row).

    Comments, regex literals and `${...}` expressions are skipped, so a type union
    (`'a' | 'b'`) or bitwise `${x | y}` never counts as string content.
    """
    i, n, line = 0, len(text), 1
    stack: List[Tuple[int, bool]] = []  # (brace depth, is-table) of each open `${`
    depth = 0
    prev = ""  # last significant token kind: a char, or "w" for word/number/closing bracket

    def template(start: int, start_line: int):
        nonlocal i, line
        buf, buf_line = [], start_line
        while i < n:
            c = text[i]
            if c == "\\":
                buf.append(text[i : i + 2])
                i += 2
                continue
            if c == "`":
                i += 1
                return "".join(buf), buf_line, False
            if c == "$" and text.startswith("${", i):
                i += 2
                return "".join(buf), buf_line, True
            if c == "\n":
                line += 1
            buf.append(c)
            i += 1
        return "".join(buf), buf_line, False

    while i < n:
        c = text[i]
        if c == "\n":
            line += 1
            i += 1
            continue
        if c in " \t\r":
            i += 1
            continue
        if text.startswith("//", i):
            j = text.find("\n", i)
            i = n if j < 0 else j
            continue
        if text.startswith("/*", i):
            j = text.find("*/", i + 2)
            j = n if j < 0 else j + 2
            line += text.count("\n", i, j)
            i = j
            continue
        if c in "'\"":
            j, start_line = i + 1, line
            while j < n and text[j] != c and text[j] != "\n":
                j += 2 if text[j] == "\\" else 1
            body = text[i + 1 : j]
            yield start_line, body, bool(_TABLE_ROW_RE.match(body))
            i = j + 1
            prev = "w"
            continue
        if c == "`" or (c == "}" and stack and depth == stack[-1][0]):
            table = None
            if c == "}":
                table = stack.pop()[1]
                depth -= 1
            i += 1
            chunk, chunk_line, opened = template(i, line)
            if table is None:
                table = bool(_TABLE_ROW_RE.match(chunk))
            yield chunk_line, chunk, table
            if opened:
                depth += 1
                stack.append((depth, table))
                prev = "{"
            else:
                prev = "w"
            continue
        if c == "/" and (prev in _REGEX_PREV_CHARS or prev == "" or prev in _REGEX_PREV_WORDS):
            j, in_class = i + 1, False
            while j < n and text[j] != "\n":
                ch = text[j]
                if ch == "\\":
                    j += 2
                    continue
                if ch == "[":
                    in_class = True
                elif ch == "]":
                    in_class = False
                elif ch == "/" and not in_class:
                    break
                j += 1
            i = j + 1
            prev = "w"
            continue
        if c.isalnum() or c in "_$":
            j = i
            while j < n and (text[j].isalnum() or text[j] in "_$"):
                j += 1
            word = text[i:j]
            prev = word if word in _REGEX_PREV_WORDS else "w"
            i = j
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        prev = "w" if c in ")]}" else c
        i += 1


PIPE_SEPARATOR = " | "
CSS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
# The tooltip card (ui/src/lib/unifiedTooltip.ts tipLinesHtml) renders `a | b` as two lines.
TOOLTIP_ATTR_RE = re.compile(r"""data-(?:tip|tooltip)[\w-]*\s*=\s*(?:"[^"]*"|'[^']*')""")
# A shell pipeline inside a copyable command (`curl ... | python3 -m json.tool`) is code, not a separator.
SHELL_PIPE_RE = re.compile(r"\| (?:python3?|jq|head|grep|tee)\b")
PIPE_BASELINE_FILE = Path(__file__).resolve().parent / "ui_pipe_separator_baseline.json"


# The 3D panel: the page that holds the rail and drawer, and the files that inject cards into it.
# The other portal files (app.js, galaxies.js, chat.js ...) still use data-tip and are not listed.
VIEW3D_FILES = (
    "portals/unified3d/index.html",
    "portals/cgm/js/viewer3d.js",
    "portals/icm/js/viewer3d.js",
    "portals/igm/js/viewer3d.js",
    "portals/ism/js/viewer3d.js",
    "portals/cgm/js/tfeditor.js",
    "portals/shared/js/tfeditor.js",
    "portals/shared/js/picker.js",
)
SCRIPT_BODY_RE = re.compile(r"(<script\b[^>]*>)(.*?)(</script>)", re.DOTALL | re.IGNORECASE)
NON_TEXT_HTML_RE = re.compile(r"<!--.*?-->|<style\b.*?</style>|<script\b.*?</script>", re.DOTALL | re.IGNORECASE)
DATA_TIP_RE = re.compile(r"\bdata-tip(?:-title|-physics|-shortcut)?(?![\w-])|\bdataset\.tip(?:Title|Physics|Shortcut)?\b")
# A number typed into the text; `${n}³` read from the manifest passes.
FIXED_GRID_OR_FPS_RE = re.compile(r"\b\d+\s*(?:³|\^3\b|<sup>3)|\b\d+\s*fps\b", re.IGNORECASE)


def _keep_newlines(text: str) -> str:
    return re.sub(r"[^\n]", " ", text)


def _html_scripts_and_markup(text: str) -> Tuple[str, str]:
    """Split a page into its inline scripts and its markup; both keep the page's line numbers."""
    scripts, pos = [], 0
    for m in SCRIPT_BODY_RE.finditer(text):
        scripts += [_keep_newlines(text[pos : m.start(2)]), m.group(2)]
        pos = m.end(2)
    scripts.append(_keep_newlines(text[pos:]))
    return "".join(scripts), NON_TEXT_HTML_RE.sub(lambda m: _keep_newlines(m.group(0)), text)


def check_view3d_tips_and_fixed_numbers(root: Path) -> Tuple[int, List[str]]:
    files = [root / rel for rel in VIEW3D_FILES if (root / rel).is_file()]
    violations: List[str] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        for m in DATA_TIP_RE.finditer(text):
            violations.append(f"{rel}:{text.count(chr(10), 0, m.start()) + 1}: {m.group(0)}; use data-tooltip")
        script, markup = _html_scripts_and_markup(text) if path.suffix == ".html" else (text, "")
        for line, part in [(1, markup), *((n, p) for n, p, _ in _js_string_parts(script))]:
            part = CSS_COMMENT_RE.sub(lambda m: _keep_newlines(m.group(0)), part)
            for m in FIXED_GRID_OR_FPS_RE.finditer(part):
                violations.append(
                    f"{rel}:{line + part.count(chr(10), 0, m.start())}: '{m.group(0)}' is typed in, not read from the manifest or measured"
                )
    return len(files), violations


def count_pipe_separators(text: str) -> List[Tuple[int, str]]:
    """Return (line, snippet) for each ` | ` inside a UI string literal.

    Markdown table rows (content starting with `|`) are data, not separators, and
    tooltip attribute values are rendered one item per line by the tooltip card.
    """
    hits: List[Tuple[int, str]] = []
    for line, part, is_table in _js_string_parts(text):
        if is_table or PIPE_SEPARATOR not in part:
            continue
        part = CSS_COMMENT_RE.sub(lambda m: _keep_newlines(m.group(0)), part)  # style sheets in template literals
        part = TOOLTIP_ATTR_RE.sub(lambda m: re.sub(r"[^\n]", " ", m.group(0)), part)
        for m in re.finditer(re.escape(PIPE_SEPARATOR), part):
            if SHELL_PIPE_RE.match(part, m.start() + 1):
                continue
            hits.append((line + part.count("\n", 0, m.start()), " ".join(part[max(0, m.start() - 40) : m.end() + 40].split())))
    return hits


def check_no_pipe_separators(root: Path, baseline: dict | None = None) -> Tuple[int, List[str]]:
    """` | ` used as a visual separator between UI items (owner rule: no dot separators).

    Files listed in scripts/ui_pipe_separator_baseline.json may keep at most their
    recorded count (shrink-only); every other UI source and 3D panel file must have none.
    """
    import json

    if baseline is None:
        baseline = json.loads(PIPE_BASELINE_FILE.read_text(encoding="utf-8")) if PIPE_BASELINE_FILE.is_file() else {}
    ui_src = root / "ui" / "src"
    files = [p for p in _walk(ui_src, (".ts", ".tsx", ".js", ".jsx")) if ".test." not in p.name] if ui_src.is_dir() else []
    files += [root / rel for rel in VIEW3D_FILES if (root / rel).is_file()]
    violations: List[str] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        if path.suffix == ".html":
            text, markup = _html_scripts_and_markup(text)
            hits = [(n, ln.strip()[:80]) for n, ln in enumerate(markup.splitlines(), 1) if PIPE_SEPARATOR in ln]
            hits += count_pipe_separators(text)
        else:
            hits = count_pipe_separators(text)
        allowed = int(baseline.get(rel, 0))
        if len(hits) > allowed:
            line, snippet = hits[0] if not allowed else hits[-1]
            violations.append(
                f"{rel}:{line}: {len(hits)} ' | ' separator(s) in UI strings (baseline {allowed}); "
                f"use separate elements with spacing: {snippet}"
            )
    return len(files), violations


def check_git_node_modules_untracked(root: Path) -> Tuple[int, List[str]]:
    try:
        proc = subprocess.run(
            ["git", "ls-files", "ui/node_modules"],
            cwd=str(root),
            capture_output=True,
            text=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        return 0, [f"git ls-files ui/node_modules failed: {exc}"]

    tracked = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
    if tracked:
        preview = ", ".join(tracked[:5])
        return len(tracked), [
            f"git tracks {len(tracked)} file(s) under ui/node_modules (e.g. {preview})"
        ]
    return 0, []


def check_canvas_and_aria_live_invariants(root: Path) -> Tuple[int, List[str]]:
    """Every non-hidden <canvas> in ui/src/components must have role and accessible name; <section> must not use aria-live."""
    comp_dir = root / "ui" / "src" / "components"
    files = _walk(comp_dir, (".ts", ".tsx")) if comp_dir.is_dir() else []
    canvas_re = re.compile(r"<canvas\b[^>]*>", re.DOTALL)
    section_live_re = re.compile(r"<section\b[^>]*\baria-live\s*=", re.DOTALL)
    violations: List[str] = []
    for path in files:
        rel = path.relative_to(root).as_posix()
        text = _strip_js_comments(path.read_text(encoding="utf-8", errors="replace"))
        for m in canvas_re.finditer(text):
            tag = m.group(0)
            if re.search(r"""\baria-hidden\s*=\s*["']true["']""", tag):
                continue
            has_role = bool(re.search(r"\brole\s*=", tag))
            has_name = bool(re.search(r"\baria-(?:label|labelledby)\s*=", tag))
            if not has_role or not has_name:
                line = text.count("\n", 0, m.start()) + 1
                violations.append(
                    f"{rel}:{line}: non-hidden <canvas> missing {'role' if not has_role else 'aria-label/aria-labelledby'}"
                )
        for m in section_live_re.finditer(text):
            line = text.count("\n", 0, m.start()) + 1
            violations.append(f"{rel}:{line}: <section> container must not declare aria-live")
    return len(files), violations


def check_portal_exports_invariant(root: Path) -> Tuple[int, List[str]]:
    checker_path = Path(__file__).resolve().parent / "portal_assets" / "check_portal_exports.py"
    spec = importlib.util.spec_from_file_location("check_portal_exports", checker_path)
    if spec is None or spec.loader is None:
        return 0, [f"unable to load {checker_path}"]
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.check_portal_exports(root)


_TEST_READS_SOURCE = re.compile(r"readFileSync\(|readdirSync\(|\?raw")
_TEST_RUNS_CODE = re.compile(r"\b(?:withDom|mounted)\(|from\s+['\"]node:vm['\"]")
_TEST_HAPPY_DOM_IMPORT = re.compile(r"^import\s+(?!type\b)([^;]*?)from\s+['\"]happy-dom['\"]", re.M | re.S)
_TEST_PROJECT_IMPORT = re.compile(r"^import\s+(?!type\b)([^;]*?)from\s+['\"](\.[^'\"]*)['\"]", re.M | re.S)
_TEST_HELPER_MODULES = re.compile(r"(domHarness|toolkitModalProUx|modalShell)$")


def _imported_bindings(clause: str) -> List[str]:
    clause = re.sub(r"//[^\n]*", "", clause)
    names = [
        part.strip().split(" as ")[-1].strip()
        for braces in re.findall(r"\{([^}]*)\}", clause)
        for part in braces.split(",")
        if part.strip() and not part.strip().startswith("type ")
    ]
    rest = re.sub(r"\{[^}]*\}", "", clause)
    return names + re.findall(r"\*\s+as\s+(\w+)", rest) + re.findall(r"^\s*(\w+)\s*,?\s*$", rest.replace("*", " ").split(" as ")[0], re.M)


def test_runs_project_code(text: str) -> bool:
    """True when the test mounts a DOM, or actually uses a value imported from project code.

    Comments are stripped first so commented-out markers never count. A relative import or
    happy-dom import only counts if one of its bindings is referenced outside the import lines
    and the module is not a shared test helper (domHarness, toolkitModalProUx, modalShell).
    """
    code = _strip_js_comments(text)
    if _TEST_RUNS_CODE.search(code):
        return True
    happy_body = _TEST_HAPPY_DOM_IMPORT.sub("", code)
    for clause in _TEST_HAPPY_DOM_IMPORT.findall(code):
        if any(re.search(rf"\b{re.escape(n)}\b", happy_body) for n in _imported_bindings(clause)):
            return True
    body = _TEST_PROJECT_IMPORT.sub("", code)
    for clause, module in _TEST_PROJECT_IMPORT.findall(code):
        if _TEST_HELPER_MODULES.search(module):
            continue
        if any(re.search(rf"\b{re.escape(n)}\b", body) for n in _imported_bindings(clause)):
            return True
    return False


def check_source_only_tests(root: Path) -> Tuple[int, List[str]]:
    """UI tests that read source text and never run or mount project code must be allowlisted.

    scripts/source_only_tests_allowlist.json maps each accepted exception to its reason, and the
    test file must start with 'Source-level on purpose: <reason>; real behaviour covered by <job or test>'.
    New grep-only tests fail here until they mount the component or are added with a reason.
    """
    import json

    allow_path = root / "scripts" / "source_only_tests_allowlist.json"
    allow = json.loads(allow_path.read_text(encoding="utf-8")) if allow_path.is_file() else {}
    violations: List[str] = []
    checked = 0
    for path in sorted((root / "ui" / "src").rglob("__tests__/*.test.ts")):
        rel = path.relative_to(root).as_posix()
        text = path.read_text(encoding="utf-8", errors="replace")
        checked += 1
        if _TEST_READS_SOURCE.search(text) and not test_runs_project_code(text) and rel not in allow:
            violations.append(f"{rel}: reads source text and never mounts or imports project code; mount it or add it to scripts/source_only_tests_allowlist.json with a reason")
    for rel in allow:
        path = root / rel
        if not path.is_file():
            violations.append(f"{rel}: allowlisted but missing")
        elif "Source-level on purpose:" not in path.read_text(encoding="utf-8", errors="replace")[:4000]:
            violations.append(f"{rel}: allowlisted but lacks the top-of-file 'Source-level on purpose:' comment")
    return checked, violations


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit HaloSight UI & README invariants.")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root directory (defaults to parent of scripts/)",
    )
    args = parser.parse_args()
    root = args.root.resolve()

    checks = [
        ("No middle dots / bullets (U+00B7, U+2022)", check_no_middle_dots),
        ("No raw LaTeX $...$ in canvas fillText()", check_no_raw_latex_in_filltext),
        ("No raw math tokens (log_10, M_sun, cm^-2, cm^-3, s^-1) in UI strings", check_no_raw_math_in_ui_strings),
        ("No raw ASCII math (log10, T_dust, Lsun) in canvas fillText()", check_no_ascii_math_in_filltext),
        ("No emoji in UI sources", check_no_emoji),
        ("No gradient text", check_no_gradient_text),
        ("No count badges", check_no_count_badges),
        ("No ' | ' separators in UI strings (shrink-only baseline)", check_no_pipe_separators),
        ("Plain names: no Instant/Flagship/Pro/Turbo/zero-friction or '... Studio' titles", check_plain_names),
        ("Button targets >= 24 px (WCAG 2.2 SC 2.5.8)", check_target_size),
        ("Canvas role/name and section aria-live invariants", check_canvas_and_aria_live_invariants),
        ("Hardcoded hex text contrast >= 4.5:1 (WCAG AA)", check_hex_text_contrast),
        ("ModalManager registration parity in ui/src/main.ts", check_modal_registration_parity),
        ("Valid local relative links in README.md", check_readme_relative_links),
        ("No tracked files under ui/node_modules", check_git_node_modules_untracked),
        ("One tooltip system: no CSS attr() pseudo-tooltips or SVG <title>", check_single_tooltip_system),
        ("No raw native title= / .title (data-tooltip only)", check_no_raw_title),
        ("3D panel: data-tooltip only, no typed-in grid size or frame rate", check_view3d_tips_and_fixed_numbers),
        ("Vendored portal ES module imports & exports resolve", check_portal_exports_invariant),
        ("Grep-only UI tests are allowlisted with a reason", check_source_only_tests),
    ]

    all_violations: List[str] = []
    print(f"=== HaloSight UI & README Invariant Audit ({root}) ===")
    for label, fn in checks:
        count, violations = fn(root)
        status = "PASS" if not violations else "FAIL"
        print(f"[{status}] {label} (checked={count}, violations={len(violations)})")
        for item in violations:
            print(f"       - {item}")
        all_violations.extend(violations)

    if all_violations:
        print(f"\nAUDIT FAILED with {len(all_violations)} violation(s).")
        return 1

    print(f"\nALL {len(checks)} UI & README INVARIANTS PASSED.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
