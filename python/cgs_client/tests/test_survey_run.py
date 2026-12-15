"""`run_survey`, `survey_spec_to_toml` and `read_survey_table` (batch survey SDK equivalent).

The CLI is replaced by a tiny stand-in executable that records its argv and environment, so these tests
need neither the Rust binary nor a server.
"""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

import pytest

from cgs_client import CgsClient, CgsError, read_survey_table, run_survey, survey_spec_to_toml

SPEC = {
    "survey": {"name": "demo"},
    "object": [{"id": "cgm-1"}, {"id": "cgm-2", "source": "hosted"}],
    "sightlines": {
        "impact_kpc": {"min": 10, "max": 50, "step": 10},
        "azimuth_deg": [0, 90],
        "num_samples": None,
    },
    "observation": {"ions": ["HI", "OVI"], "resolving_power": 20000, "snr": 15.5},
    "covering": {"log_n_min": {"OVI": 13.5}},
}


def _fake_cgs(tmp_path: Path, exit_code: int = 0, stdout: str = '{"rays_run": 3}', stderr: str = "") -> Path:
    script = tmp_path / "fake_cgs"
    log = tmp_path / "call.json"
    script.write_text(
        f"#!{sys.executable}\n"
        "import json, os, sys\n"
        f"json.dump({{'argv': sys.argv[1:], 'token': os.environ.get('CGS_AUTH_TOKEN')}}, open({str(log)!r}, 'w'))\n"
        f"sys.stderr.write({stderr!r})\n"
        f"sys.stdout.write({stdout!r})\n"
        f"sys.exit({exit_code})\n"
    )
    script.chmod(script.stat().st_mode | stat.S_IEXEC)
    return script


def test_toml_serialization_shapes():
    text = survey_spec_to_toml(SPEC)
    assert "[survey]\nname = \"demo\"" in text
    assert text.count("[[object]]") == 2 and 'source = "hosted"' in text
    assert "[sightlines.impact_kpc]" in text and "step = 10" in text
    assert "num_samples" not in text  # None is omitted
    assert "[covering.log_n_min]\nOVI = 13.5" in text
    assert "snr = 15.5" in text and "ions = [\"HI\", \"OVI\"]" in text
    if sys.version_info >= (3, 11):
        import tomllib

        parsed = tomllib.loads(text)
        assert parsed["object"][1]["id"] == "cgm-2"
        assert parsed["sightlines"]["impact_kpc"] == {"min": 10, "max": 50, "step": 10}
        assert parsed["observation"]["resolving_power"] == 20000


def test_toml_rejects_non_finite_and_unknown_types():
    with pytest.raises(ValueError):
        survey_spec_to_toml({"a": {"b": float("nan")}})
    with pytest.raises(ValueError):
        survey_spec_to_toml({"a": {"b": object()}})


def test_run_survey_builds_command_and_injects_client_server_and_token(tmp_path):
    fake = _fake_cgs(tmp_path)
    out = tmp_path / "out"
    client = CgsClient("http://127.0.0.1:19999", token="secret-token")
    summary = run_survey(
        SPEC, out, allow_standin=True, workers=2, shard="1/4", collect=False, client=client, cgs_bin=str(fake)
    )
    assert summary == {"rays_run": 3}
    call = json.loads((tmp_path / "call.json").read_text())
    argv = call["argv"]
    assert argv[:2] == ["survey", "run"] and "--json" in argv and "--allow-standin" in argv and "--no-collect" in argv
    assert argv[argv.index("--shard") + 1] == "1/4" and argv[argv.index("--workers") + 1] == "2"
    spec_text = (out / "spec_input.toml").read_text()
    assert 'url = "http://127.0.0.1:19999"' in spec_text
    # The token travels in the environment only: not on the command line, not in the spec file.
    assert call["token"] == "secret-token"
    assert "secret-token" not in " ".join(argv) and "secret-token" not in spec_text


def test_run_survey_keeps_an_explicit_server_and_path_specs(tmp_path):
    fake = _fake_cgs(tmp_path)
    spec = dict(SPEC, server={"url": "https://example.org"})
    run_survey(spec, tmp_path / "o1", client=CgsClient("http://127.0.0.1:19999"), cgs_bin=str(fake))
    assert 'url = "https://example.org"' in (tmp_path / "o1" / "spec_input.toml").read_text()
    path = tmp_path / "mine.toml"
    path.write_text("[survey]\nname='x'\n")
    run_survey(path, tmp_path / "o2", client=CgsClient("http://127.0.0.1:19999"), cgs_bin=str(fake))
    assert json.loads((tmp_path / "call.json").read_text())["argv"][2] == str(path)
    assert not (tmp_path / "o2" / "spec_input.toml").exists()


def test_run_survey_surfaces_cli_refusal_and_missing_binary(tmp_path):
    fake = _fake_cgs(tmp_path, exit_code=2, stdout="", stderr="error: pass --allow-standin\n")
    with pytest.raises(CgsError, match="allow-standin"):
        run_survey(SPEC, tmp_path / "o", cgs_bin=str(fake))
    with pytest.raises(CgsError, match="could not run"):
        run_survey(SPEC, tmp_path / "o", cgs_bin=str(tmp_path / "missing"))


def test_read_survey_table_types_and_nulls(tmp_path):
    (tmp_path / "rays.csv").write_text("ray_key,b_kpc,n,fit,provenance\nabc,25.5,3,,real_cells\nde\"f,50,4,1.5,stand_in\n".replace('de"f', "def"))
    rows = read_survey_table(tmp_path)
    assert rows[0] == {"ray_key": "abc", "b_kpc": 25.5, "n": 3, "fit": None, "provenance": "real_cells"}
    assert rows[1]["b_kpc"] == 50 and rows[1]["provenance"] == "stand_in"
    with pytest.raises(ValueError):
        read_survey_table(tmp_path, "../etc")
    assert os.path.exists(tmp_path / "rays.csv")


def test_run_survey_without_a_client_uses_the_in_process_engine(tmp_path):
    fake = _fake_cgs(tmp_path)
    run_survey(SPEC, tmp_path / "o", cgs_bin=str(fake))
    assert "url" not in (tmp_path / "o" / "spec_input.toml").read_text()
    assert json.loads((tmp_path / "call.json").read_text())["token"] is None


def test_run_survey_unwraps_the_json_error_of_the_cli(tmp_path):
    fake = _fake_cgs(tmp_path, exit_code=2, stdout='{"error": "object(s) x use source = procedural", "ok": false}')
    with pytest.raises(CgsError) as exc:
        run_survey(SPEC, tmp_path / "o", cgs_bin=str(fake))
    assert exc.value.message == "object(s) x use source = procedural"
