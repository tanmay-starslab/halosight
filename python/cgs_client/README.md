# `cgs-client` — Zero-Dependency Python SDK for Cosmic Gas Studio

A lightweight, stdlib-first Python SDK for driving a local or HPC **Cosmic Gas Studio (`cgs-server`)** instance from Jupyter notebooks, analysis scripts, and automated pipelines.

## Features
- **Zero hard dependencies:** REST client over `urllib.request` and RFC 6455 `/ws/live` JSON-RPC 2.0 over stdlib `socket`/`ssl`.
- **Optional NumPy integration:** Push arbitrary 3D NumPy arrays directly into CGS (`push_numpy_volume`) and retrieve live 2D projection frames as `numpy.ndarray` (`get_frame`).
- **`yt` / `Trident` LightRay import:** Send any `.h5` LightRay straight into CGS's 16-ion exact Voigt synthesizer (`load_trident_lightray`).
- **3D FITS IFU Moment Maps & Spaxels:** Load MUSE / KCWI / iMaNGA / ALMA / VLA FITS datacubes and query Moment-0/1/2 maps and 1D spaxel spectra (`load_ifu`, `ifu_moments`, `ifu_spaxel`).

## Quickstart

```python
from cgs_client import CgsClient

with CgsClient("http://127.0.0.1:8795") as cgs:
    print(cgs.health())
    ray = cgs.cast_ray(
        object_id="cgm-488530",
        scale="CGM",
        origin_kpc=[-200.0, 45.0, 0.0],
        direction=[1.0, 0.0, 0.0],
        length_kpc=400.0,
        resolving_power=20_000.0,
        snr=30.0,
    )
    ovi = next(s for s in ray["spectra"] if s["name"] == "OVI")
    print(f"O VI log10(N) = {ovi['log10_n_cm2']:.2f}, EW = {ovi['ew_angstrom']:.3f} A")
```
