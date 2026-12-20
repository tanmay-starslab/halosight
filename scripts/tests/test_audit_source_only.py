"""The grep-only-test audit must not count unused, type-only or helper imports as running project code."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from audit_ui_invariants import test_runs_project_code as runs  # noqa: E402

READ = "import { readFileSync } from 'node:fs';\n"


def test_unused_project_import_is_not_running_code():
    assert not runs(READ + "import { Foo } from '../components/Foo';\nreadFileSync('x');\n")


def test_helper_import_is_not_running_code():
    assert not runs(READ + "import { withDomLike } from './domHarness';\nwithDomLike(); readFileSync('x');\n")


def test_type_only_import_is_not_running_code():
    assert not runs(READ + "import type { Foo } from '../components/Foo';\nimport { type Bar } from '../Bar';\nlet a: Foo; let b: Bar;\n")


def test_used_named_namespace_and_default_imports_count():
    assert runs(READ + "import { Foo } from '../Foo';\nnew Foo();\n")
    assert runs(READ + "import * as ns from '../ns.js';\nns.go();\n")
    assert runs(READ + "import dflt from '../d';\ndflt();\n")
    assert runs(READ + "import { A as B } from '../a';\nObject.values(B);\n")


def test_mount_markers_count():
    assert runs(READ + "withDom(() => {});\n")
    assert runs(READ + "import { Window } from 'happy-dom';\nconst w = new Window();\n")


def test_unused_happy_dom_and_comment_markers_do_not_count():
    assert not runs(READ + "import { Window } from 'happy-dom';\nreadFileSync('x');\n")
    assert not runs(READ + "// withDom(() => {});\n/* from 'node:vm' */\nreadFileSync('x');\n")
    assert not runs(READ + 'import { Foo } from "../Foo";\n')
