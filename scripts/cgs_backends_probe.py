#!/usr/bin/env python3
"""HaloSight Scientific Backends & Upstream Dependency Probe.

Pure-stdlib Python 3 probe invoked by `cgs-server` (`GET /api/backends/status`)
to inspect the active Python environment and detect installed upstream
astrophysics packages and scientific CLI binaries without performing slow or
side-effecting top-level module imports.
"""

from __future__ import annotations

import argparse
import importlib.metadata as importlib_metadata
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class BackendSpec:
    id: str
    toolkit_id: str
    name: str
    category: str
    import_name: str
    pip_package: str
    install_cmd: str
    upgrade_cmd: str
    mamba_cmd: str
    kind: str = "python"  # "python" | "binary"
    binary_names: tuple[str, ...] = ()
    env_var: str | None = None
    env_vars: tuple[str, ...] = ()
    env_bin_dirs: tuple[str, ...] = ()
    dist_names: tuple[str, ...] = ()
    alt_import_names: tuple[str, ...] = ()
    allow_python_fallback: bool = False
    min_version: str = "0.1.0"
    supported_extensions: tuple[str, ...] = (".fits", ".hdf5", ".h5", ".dat", ".csv")


BACKEND_CATALOG: tuple[BackendSpec, ...] = (
    # --- CGM & Spectroscopy ---
    BackendSpec(
        id="yt",
        toolkit_id="trident-yt",
        name="yt",
        category="CGM & Spectroscopy",
        import_name="yt",
        pip_package="yt",
        install_cmd="pip install yt",
        upgrade_cmd="pip install --upgrade yt",
        mamba_cmd="mamba install -c conda-forge yt",
        min_version="4.2.0",
        supported_extensions=(".hdf5", ".h5", ".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="trident",
        toolkit_id="trident-yt",
        name="Trident",
        category="CGM & Spectroscopy",
        import_name="trident",
        pip_package="trident",
        install_cmd="pip install trident",
        upgrade_cmd="pip install --upgrade trident",
        mamba_cmd="mamba install -c conda-forge trident",
        min_version="1.2.0",
        supported_extensions=(".hdf5", ".h5", ".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="linetools",
        toolkit_id="linetools",
        name="linetools",
        category="CGM & Spectroscopy",
        import_name="linetools",
        pip_package="linetools",
        install_cmd="pip install linetools",
        upgrade_cmd="pip install --upgrade linetools",
        mamba_cmd="mamba install -c conda-forge linetools",
        min_version="0.3.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="voigtfit",
        toolkit_id="voigtfit",
        name="VoigtFit",
        category="CGM & Spectroscopy",
        import_name="VoigtFit",
        pip_package="VoigtFit",
        install_cmd="pip install VoigtFit",
        upgrade_cmd="pip install --upgrade VoigtFit",
        mamba_cmd="mamba install -c conda-forge voigtfit",
        dist_names=("VoigtFit", "voigtfit"),
        min_version="3.20.0",
        supported_extensions=(".fits", ".dat", ".csv", ".hdf5"),
    ),
    BackendSpec(
        id="pyigm",
        toolkit_id="pyigm",
        name="pyigm",
        category="CGM & Spectroscopy",
        import_name="pyigm",
        pip_package="pyigm",
        install_cmd="pip install git+https://github.com/pyigm/pyigm.git",
        upgrade_cmd="pip install --upgrade git+https://github.com/pyigm/pyigm.git",
        mamba_cmd="pip install git+https://github.com/pyigm/pyigm.git",
        min_version="0.1.dev0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="rbcodes",
        toolkit_id="rbcodes",
        name="rbcodes",
        category="CGM & Spectroscopy",
        import_name="rbcodes",
        pip_package="rbcodes",
        install_cmd="pip install git+https://github.com/rongmon/rbcodes.git",
        upgrade_cmd="pip install --upgrade git+https://github.com/rongmon/rbcodes.git",
        mamba_cmd="pip install git+https://github.com/rongmon/rbcodes.git",
        min_version="0.1.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="cloudy",
        toolkit_id="cloudy",
        name="CLOUDY",
        category="CGM & Spectroscopy",
        import_name="cloudy",
        pip_package="cloudy",
        install_cmd="mamba install -c conda-forge cloudy",
        upgrade_cmd="mamba update -c conda-forge cloudy",
        mamba_cmd="mamba install -c conda-forge cloudy",
        kind="binary",
        binary_names=("cloudy", "cloudy.exe"),
        env_vars=("CLOUDY_EXE",),
        min_version="23.01",
        supported_extensions=(".dat", ".csv", ".txt"),
    ),
    BackendSpec(
        id="vpfit",
        toolkit_id="vpfit",
        name="VPFIT",
        category="CGM & Spectroscopy",
        import_name="vpfit",
        pip_package="vpfit",
        install_cmd="No conda/pip package: build VPFIT v12+ from source (https://people.ast.cam.ac.uk/~rfc/vpfit.html)",
        upgrade_cmd="No conda/pip package: build VPFIT v12+ from source (https://people.ast.cam.ac.uk/~rfc/vpfit.html)",
        mamba_cmd="No conda/pip package: build VPFIT v12+ from source (https://people.ast.cam.ac.uk/~rfc/vpfit.html)",
        kind="binary",
        binary_names=("vpfit", "vpfit12"),
        env_var="VPFIT_EXE",
        min_version="12.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="msaexp",
        toolkit_id="msaexp",
        name="msaexp",
        category="CGM & Spectroscopy",
        import_name="msaexp",
        pip_package="msaexp",
        install_cmd="pip install msaexp",
        upgrade_cmd="pip install --upgrade msaexp",
        mamba_cmd="pip install msaexp",
        min_version="0.7.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="grizli",
        toolkit_id="grizli",
        name="Grizli",
        category="CGM & Spectroscopy",
        import_name="grizli",
        pip_package="grizli",
        install_cmd="pip install grizli",
        upgrade_cmd="pip install --upgrade grizli",
        mamba_cmd="mamba install -c conda-forge grizli",
        min_version="1.9.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="rascas",
        toolkit_id="rascas",
        name="RASCAS",
        category="CGM & Spectroscopy",
        kind="binary",
        import_name="rascas",
        pip_package="rascas",
        install_cmd="No pip package: build RASCAS from source",
        upgrade_cmd="No pip package: build RASCAS from source",
        mamba_cmd="No pip package: build RASCAS from source",
        binary_names=("RASCAS", "rascas", "colt"),
        min_version="1.0.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    # --- Galaxy, ISM & Stars ---
    BackendSpec(
        id="pyneb",
        toolkit_id="pyneb",
        name="PyNeb",
        category="Galaxy, ISM & Stars",
        import_name="pyneb",
        pip_package="PyNeb",
        install_cmd="pip install PyNeb",
        upgrade_cmd="pip install --upgrade PyNeb",
        mamba_cmd="mamba install -c conda-forge pyneb",
        dist_names=("PyNeb", "pyneb"),
        min_version="1.1.18",
        supported_extensions=(".dat", ".csv", ".fits"),
    ),
    BackendSpec(
        id="ppxf",
        toolkit_id="ppxf",
        name="pPXF",
        category="Galaxy, ISM & Stars",
        import_name="ppxf",
        pip_package="ppxf",
        install_cmd="pip install ppxf",
        upgrade_cmd="pip install --upgrade ppxf",
        mamba_cmd="mamba install -c conda-forge ppxf",
        min_version="9.0.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="prospector",
        toolkit_id="prospector",
        name="Prospector",
        category="Galaxy, ISM & Stars",
        import_name="prospect",
        pip_package="astro-prospector",
        install_cmd="pip install astro-prospector",
        upgrade_cmd="pip install --upgrade astro-prospector",
        mamba_cmd="mamba install -c conda-forge astro-prospector",
        dist_names=("astro-prospector", "prospector"),
        min_version="1.3.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="bagpipes",
        toolkit_id="bagpipes",
        name="BAGPIPES",
        category="Galaxy, ISM & Stars",
        import_name="bagpipes",
        pip_package="bagpipes",
        install_cmd="pip install bagpipes",
        upgrade_cmd="pip install --upgrade bagpipes",
        mamba_cmd="mamba install -c conda-forge bagpipes",
        min_version="1.0.0",
        supported_extensions=(".fits", ".dat", ".csv", ".hdf5"),
    ),
    BackendSpec(
        id="cigale",
        toolkit_id="cigale",
        name="CIGALE",
        category="Galaxy, ISM & Stars",
        import_name="pcigale",
        pip_package="pcigale",
        install_cmd="pip install git+https://gitlab.lam.fr/cigale/cigale.git",
        upgrade_cmd="pip install --upgrade git+https://gitlab.lam.fr/cigale/cigale.git",
        mamba_cmd="pip install git+https://gitlab.lam.fr/cigale/cigale.git",
        min_version="2022.1",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="dsps",
        toolkit_id="dsps",
        name="DSPS / Diffstar",
        category="Galaxy, ISM & Stars",
        import_name="dsps",
        pip_package="dsps",
        install_cmd="pip install dsps",
        upgrade_cmd="pip install --upgrade dsps",
        mamba_cmd="mamba install -c conda-forge dsps",
        min_version="0.3.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="galapy",
        toolkit_id="galapy",
        name="GalaPy",
        category="Galaxy, ISM & Stars",
        import_name="galapy",
        pip_package="galapy-fit",
        install_cmd="pip install galapy-fit",
        upgrade_cmd="pip install --upgrade galapy-fit",
        mamba_cmd="pip install galapy-fit",
        dist_names=("galapy-fit", "galapy"),
        min_version="1.0.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="powderday",
        toolkit_id="powderday",
        name="powderday",
        category="Galaxy, ISM & Stars",
        import_name="powderday",
        pip_package="powderday",
        install_cmd="pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion",
        upgrade_cmd="pip install --upgrade git+https://github.com/dnarayanan/powderday.git fsps hyperion",
        mamba_cmd="pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion",
        min_version="0.2.0",
        supported_extensions=(".hdf5", ".h5", ".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="skirt",
        toolkit_id="skirt",
        name="SKIRT",
        category="Galaxy, ISM & Stars",
        import_name="pts",
        pip_package="skirt-pts",
        install_cmd="mamba install -c conda-forge skirt",
        upgrade_cmd="mamba update -c conda-forge skirt",
        mamba_cmd="mamba install -c conda-forge skirt",
        kind="binary",
        binary_names=("skirt",),
        env_var="SKIRT_EXE",
        allow_python_fallback=True,
        min_version="9.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="radmc3d",
        toolkit_id="skirt",
        name="RADMC-3D",
        category="Galaxy, ISM & Stars",
        import_name="radmc3dPy",
        pip_package="radmc3dPy",
        install_cmd="mamba install -c conda-forge radmc3d",
        upgrade_cmd="mamba update -c conda-forge radmc3d",
        mamba_cmd="mamba install -c conda-forge radmc3d",
        kind="binary",
        binary_names=("radmc3d",),
        env_var="RADMC3D_EXE",
        dist_names=("radmc3dPy", "radmc3dpy"),
        allow_python_fallback=True,
        min_version="2.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="radex",
        toolkit_id="radex",
        name="RADEX",
        category="Galaxy, ISM & Stars",
        import_name="pythonradex",
        pip_package="pythonradex",
        install_cmd="pip install pythonradex",
        upgrade_cmd="pip install --upgrade pythonradex",
        mamba_cmd="pip install pythonradex",
        binary_names=("radex",),
        min_version="3.0.0",
        supported_extensions=(".dat", ".csv", ".fits", ".hdf5", ".h5"),
    ),
    BackendSpec(
        id="galfit",
        toolkit_id="galfit",
        name="GALFIT",
        category="Galaxy, ISM & Stars",
        import_name="galfit",
        pip_package="galfit",
        install_cmd="mamba install -c conda-forge galfit",
        upgrade_cmd="mamba update -c conda-forge galfit",
        mamba_cmd="mamba install -c conda-forge galfit",
        kind="binary",
        binary_names=("galfit",),
        env_var="GALFIT_EXE",
        min_version="3.0.5",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="statmorph",
        toolkit_id="galfit",
        name="statmorph",
        category="Galaxy, ISM & Stars",
        import_name="statmorph",
        pip_package="statmorph",
        install_cmd="pip install statmorph photutils astropy",
        upgrade_cmd="pip install --upgrade statmorph photutils astropy",
        mamba_cmd="mamba install -c conda-forge statmorph photutils astropy",
        kind="python",
        min_version="0.6.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="eazy-sextractor",
        toolkit_id="eazy-sextractor",
        name="EAZY / SExtractor",
        category="Galaxy, ISM & Stars",
        import_name="eazy",
        pip_package="eazy",
        install_cmd="pip install eazy sep",
        upgrade_cmd="pip install --upgrade eazy sep",
        mamba_cmd="mamba install -c conda-forge eazy sep",
        dist_names=("eazy", "eazy-py"),
        min_version="0.6.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="sep",
        toolkit_id="eazy-sextractor",
        name="SEP (Source Extractor)",
        category="Galaxy, ISM & Stars",
        import_name="sep",
        pip_package="sep",
        install_cmd="pip install sep",
        upgrade_cmd="pip install --upgrade sep",
        mamba_cmd="mamba install -c conda-forge sep",
        dist_names=("sep", "sep-pjw"),
        min_version="1.2.0",
        supported_extensions=(".fits", ".fit", ".csv"),
    ),
    BackendSpec(
        id="mesa",
        toolkit_id="mesa",
        name="MESA",
        category="Galaxy, ISM & Stars",
        import_name="mesa_reader",
        pip_package="mesa_reader",
        install_cmd="pip install mesa_reader",
        upgrade_cmd="pip install --upgrade mesa_reader",
        mamba_cmd="pip install mesa_reader",
        min_version="0.3.0",
        supported_extensions=(".dat", ".csv", ".hdf5"),
    ),
    BackendSpec(
        id="phoebe",
        toolkit_id="phoebe",
        name="PHOEBE",
        category="Galaxy, ISM & Stars",
        import_name="phoebe",
        pip_package="phoebe",
        install_cmd="pip install phoebe",
        upgrade_cmd="pip install --upgrade phoebe",
        mamba_cmd="mamba install -c conda-forge phoebe",
        min_version="2.4.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="agama",
        toolkit_id="agama",
        name="AGAMA",
        category="Galaxy, ISM & Stars",
        import_name="agama",
        pip_package="agama",
        install_cmd="pip install agama",
        upgrade_cmd="pip install --upgrade agama",
        mamba_cmd="mamba install -c conda-forge agama",
        min_version="1.0.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="galax",
        toolkit_id="galax",
        name="Galax",
        category="Galaxy, ISM & Stars",
        import_name="galax",
        pip_package="galax",
        install_cmd="pip install galax",
        upgrade_cmd="pip install --upgrade galax",
        mamba_cmd="pip install galax",
        min_version="0.1.0",
        supported_extensions=(".csv", ".txt", ".dat"),
    ),
    BackendSpec(
        id="gala",
        toolkit_id="galpy-gala",
        name="gala",
        category="Galaxy, ISM & Stars",
        import_name="gala",
        pip_package="gala",
        install_cmd="pip install gala",
        upgrade_cmd="pip install --upgrade gala",
        mamba_cmd="mamba install -c conda-forge gala",
        min_version="1.8.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="galpy",
        toolkit_id="galpy-gala",
        name="galpy",
        category="Galaxy, ISM & Stars",
        import_name="galpy",
        pip_package="galpy",
        install_cmd="pip install galpy",
        upgrade_cmd="pip install --upgrade galpy",
        mamba_cmd="mamba install -c conda-forge galpy",
        min_version="1.9.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    # --- High-Energy & Clusters ---
    BackendSpec(
        id="xspec",
        toolkit_id="xspec",
        name="XSPEC",
        category="High-Energy & Clusters",
        import_name="xspec",
        pip_package="pyxspec",
        install_cmd="mamba install -c conda-forge heasoft",
        upgrade_cmd="mamba update -c conda-forge heasoft",
        mamba_cmd="mamba install -c conda-forge heasoft",
        kind="binary",
        binary_names=("xspec",),
        env_bin_dirs=("HEADAS",),
        allow_python_fallback=True,
        min_version="12.13",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="lenstronomy",
        toolkit_id="lenstronomy",
        name="lenstronomy",
        category="High-Energy & Clusters",
        import_name="lenstronomy",
        pip_package="lenstronomy",
        install_cmd="pip install lenstronomy",
        upgrade_cmd="pip install --upgrade lenstronomy",
        mamba_cmd="mamba install -c conda-forge lenstronomy",
        min_version="1.11.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="halox",
        toolkit_id="halox",
        name="HaloX",
        category="High-Energy & Clusters",
        import_name="halox",
        pip_package="halox",
        install_cmd="pip install halox",
        upgrade_cmd="pip install --upgrade halox",
        mamba_cmd="pip install halox",
        min_version="0.1.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="pianistpy",
        toolkit_id="pianistpy",
        name="pianistpy",
        category="High-Energy & Clusters",
        import_name="pianistpy",
        pip_package="pianistpy",
        install_cmd="pip install pianistpy",
        upgrade_cmd="pip install --upgrade pianistpy",
        mamba_cmd="pip install pianistpy",
        min_version="0.1.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    # --- Cosmology & Exoplanets ---
    BackendSpec(
        id="colossus",
        toolkit_id="colossus",
        name="Colossus",
        category="Cosmology & Exoplanets",
        import_name="colossus",
        pip_package="colossus",
        install_cmd="pip install colossus",
        upgrade_cmd="pip install --upgrade colossus",
        mamba_cmd="mamba install -c conda-forge colossus",
        min_version="1.3.0",
        supported_extensions=(".dat", ".csv", ".hdf5"),
    ),
    BackendSpec(
        id="camb-class",
        toolkit_id="camb-class",
        name="CAMB / CLASS",
        category="Cosmology & Exoplanets",
        import_name="camb",
        pip_package="camb",
        install_cmd="pip install camb classy",
        upgrade_cmd="pip install --upgrade camb classy",
        mamba_cmd="mamba install -c conda-forge camb classy",
        dist_names=("camb", "classy"),
        alt_import_names=("classy",),
        min_version="1.5.0",
        supported_extensions=(".dat", ".csv", ".hdf5"),
    ),
    BackendSpec(
        id="halotools",
        toolkit_id="halotools",
        name="Halotools",
        category="Cosmology & Exoplanets",
        import_name="halotools",
        pip_package="halotools",
        install_cmd="pip install halotools halomod",
        upgrade_cmd="pip install --upgrade halotools halomod",
        mamba_cmd="mamba install -c conda-forge halotools halomod",
        min_version="0.8.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="halomod",
        toolkit_id="halotools",
        name="halomod",
        category="Cosmology & Exoplanets",
        import_name="halomod",
        pip_package="halomod",
        install_cmd="pip install halotools halomod",
        upgrade_cmd="pip install --upgrade halotools halomod",
        mamba_cmd="mamba install -c conda-forge halomod",
        min_version="2.0.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="rebound",
        toolkit_id="rebound",
        name="REBOUND",
        category="Cosmology & Exoplanets",
        import_name="rebound",
        pip_package="rebound",
        install_cmd="pip install rebound",
        upgrade_cmd="pip install --upgrade rebound",
        mamba_cmd="mamba install -c conda-forge rebound",
        min_version="4.0.0",
        supported_extensions=(".dat", ".csv", ".hdf5", ".h5"),
    ),
    BackendSpec(
        id="smart",
        toolkit_id="smart",
        name="SMART",
        category="Cosmology & Exoplanets",
        import_name="smart",
        pip_package="smart",
        install_cmd="No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI)",
        upgrade_cmd="No pip package: update SMART from https://github.com/ch-var/SMART",
        mamba_cmd="No pip package: install SMART from https://github.com/ch-var/SMART",
        dist_names=("smart", "SMART"),
        alt_import_names=("SMART",),
        min_version="1.0.0",
        supported_extensions=(".fits", ".dat", ".csv"),
    ),
    BackendSpec(
        id="thor",
        toolkit_id="thor",
        name="THOR",
        category="Cosmology & Exoplanets",
        import_name="thor",
        pip_package="thor",
        install_cmd="No pip package: build THOR from source (https://github.com/cbyrohl/thor)",
        upgrade_cmd="No pip package: build THOR from source (https://github.com/cbyrohl/thor)",
        mamba_cmd="No pip package: build THOR from source (https://github.com/cbyrohl/thor)",
        kind="binary",
        binary_names=("thor",),
        env_var="THOR_EXE",
        dist_names=("thor",),
        min_version="1.0.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    # --- Simulations & Data / Compute ---
    BackendSpec(
        id="arepo-sublink",
        toolkit_id="arepo-sublink",
        name="Arepo / SubLink",
        category="Data & Compute",
        import_name="illustris_python",
        pip_package="illustris_python",
        install_cmd="pip install h5py illustris_python",
        upgrade_cmd="pip install --upgrade h5py illustris_python",
        mamba_cmd="mamba install -c conda-forge h5py",
        binary_names=("arepo", "Arepo"),
        env_var="AREPO_EXE",
        min_version="0.1.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="athena",
        toolkit_id="athena",
        name="Athena++",
        category="Data & Compute",
        import_name="athena_read",
        pip_package="athena-read",
        install_cmd="No pip package: copy vis/python/athena_read.py from https://github.com/PrincetonUniversity/athena",
        upgrade_cmd="No pip package: copy vis/python/athena_read.py from https://github.com/PrincetonUniversity/athena",
        mamba_cmd="No pip package: copy vis/python/athena_read.py from https://github.com/PrincetonUniversity/athena",
        min_version="0.1.0",
        supported_extensions=(".athdf", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="enzo-grackle",
        toolkit_id="enzo-grackle",
        name="Enzo / Grackle",
        category="Data & Compute",
        import_name="gracklepy",
        pip_package="gracklepy",
        install_cmd="pip install gracklepy",
        upgrade_cmd="pip install --upgrade gracklepy",
        mamba_cmd="mamba install -c conda-forge grackle",
        binary_names=("enzo",),
        env_var="ENZO_EXE",
        dist_names=("gracklepy", "pygrackle"),
        alt_import_names=("pygrackle",),
        min_version="1.2",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="gizmo-fire",
        toolkit_id="gizmo-fire",
        name="GIZMO / FIRE",
        category="Data & Compute",
        import_name="gizmo_analysis",
        pip_package="gizmo_analysis",
        install_cmd="pip install gizmo_analysis",
        upgrade_cmd="pip install --upgrade gizmo_analysis",
        mamba_cmd="pip install gizmo_analysis",
        binary_names=("GIZMO", "gizmo"),
        env_var="GIZMO_EXE",
        min_version="0.1.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="pynbody-tangos",
        toolkit_id="pynbody-tangos",
        name="pynbody / tangos",
        category="Data & Compute",
        import_name="pynbody",
        pip_package="pynbody",
        install_cmd="pip install pynbody tangos",
        upgrade_cmd="pip install --upgrade pynbody tangos",
        mamba_cmd="mamba install -c conda-forge pynbody tangos",
        min_version="1.6.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv", ".txt"),
    ),
    BackendSpec(
        id="ramses",
        toolkit_id="ramses",
        name="RAMSES",
        category="Data & Compute",
        import_name="osyris",
        pip_package="osyris",
        install_cmd="pip install osyris yt",
        upgrade_cmd="pip install --upgrade osyris yt",
        mamba_cmd="mamba install -c conda-forge osyris yt",
        binary_names=("ramses3d", "ramses"),
        env_var="RAMSES_EXE",
        dist_names=("osyris", "yt", "pymses"),
        alt_import_names=("yt", "pymses"),
        min_version="3.0.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="rockstar",
        toolkit_id="rockstar",
        name="Rockstar",
        category="Data & Compute",
        import_name="rockstar",
        pip_package="rockstar",
        install_cmd="mamba install -c conda-forge rockstar",
        upgrade_cmd="mamba update -c conda-forge rockstar",
        mamba_cmd="mamba install -c conda-forge rockstar",
        kind="binary",
        binary_names=("rockstar", "rockstar-galaxies"),
        min_version="0.99.9",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="ytree",
        toolkit_id="rockstar",
        name="ytree",
        category="Data & Compute",
        import_name="ytree",
        pip_package="ytree",
        install_cmd="pip install ytree",
        upgrade_cmd="pip install --upgrade ytree",
        mamba_cmd="mamba install -c conda-forge ytree",
        kind="python",
        min_version="3.0.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="swift",
        toolkit_id="swift",
        name="SWIFT / swiftsimio",
        category="Data & Compute",
        import_name="swiftsimio",
        pip_package="swiftsimio",
        install_cmd="pip install swiftsimio",
        upgrade_cmd="pip install --upgrade swiftsimio",
        mamba_cmd="mamba install -c conda-forge swiftsimio",
        binary_names=("swift", "swift_mpi"),
        env_var="SWIFT_EXE",
        min_version="9.0.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="emcee",
        toolkit_id="emcee-dynesty",
        name="emcee",
        category="Data & Compute",
        import_name="emcee",
        pip_package="emcee",
        install_cmd="pip install emcee",
        upgrade_cmd="pip install --upgrade emcee",
        mamba_cmd="mamba install -c conda-forge emcee",
        min_version="3.1.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="dynesty",
        toolkit_id="emcee-dynesty",
        name="dynesty",
        category="Data & Compute",
        import_name="dynesty",
        pip_package="dynesty",
        install_cmd="pip install dynesty",
        upgrade_cmd="pip install --upgrade dynesty",
        mamba_cmd="mamba install -c conda-forge dynesty",
        min_version="2.1.0",
        supported_extensions=(".hdf5", ".h5", ".dat", ".csv"),
    ),
    # --- Core Scientific Python ---
    BackendSpec(
        id="astropy",
        toolkit_id="core",
        name="Astropy",
        category="Core Scientific Python",
        import_name="astropy",
        pip_package="astropy",
        install_cmd="pip install astropy",
        upgrade_cmd="pip install --upgrade astropy",
        mamba_cmd="mamba install -c conda-forge astropy",
        min_version="5.0.0",
        supported_extensions=(".fits", ".hdf5", ".h5", ".dat", ".csv"),
    ),
    BackendSpec(
        id="scipy",
        toolkit_id="core",
        name="SciPy",
        category="Core Scientific Python",
        import_name="scipy",
        pip_package="scipy",
        install_cmd="pip install scipy",
        upgrade_cmd="pip install --upgrade scipy",
        mamba_cmd="mamba install -c conda-forge scipy",
        min_version="1.10.0",
        supported_extensions=(".dat", ".csv", ".hdf5", ".h5", ".txt"),
    ),
)

_VERSION_TOKEN_RE = re.compile(r"\b(\d+\.\d+(?:\.\d+)?(?:[a-zA-Z0-9._-]*)?)\b")


def _env_dir_name(raw: str) -> str:
    stripped = raw.strip()
    if not stripped:
        return ""
    base = os.path.basename(os.path.normpath(stripped))
    return "" if base in ("", ".", "..") else base


def detect_env_info() -> tuple[str, str | None]:
    """Detect active Python environment type (mamba/conda/venv/system) and name."""
    conda_prefix = os.environ.get("CONDA_PREFIX", "").strip()
    mamba_root = os.environ.get("MAMBA_ROOT_PREFIX", "").strip()
    conda_env = os.environ.get("CONDA_DEFAULT_ENV", "").strip()
    virtual_env = os.environ.get("VIRTUAL_ENV", "").strip()
    prefix = sys.prefix or ""
    prefix_lower = prefix.lower()
    exe_lower = (sys.executable or "").lower()

    if mamba_root or "mamba" in conda_prefix.lower() or "mamba" in prefix_lower or "mamba" in exe_lower:
        name = conda_env or _env_dir_name(conda_prefix or prefix) or "mamba"
        return "mamba", name

    if conda_prefix or (prefix and os.path.isdir(os.path.join(prefix, "conda-meta"))):
        name = conda_env or _env_dir_name(conda_prefix or prefix) or "conda"
        return "conda", name

    if virtual_env or (getattr(sys, "base_prefix", prefix) != prefix):
        name = _env_dir_name(virtual_env or prefix) or "venv"
        return "venv", name

    return "system", None


def _lookup_dist_version(spec: BackendSpec) -> str | None:
    candidates = list(spec.dist_names) + [spec.pip_package, spec.import_name, spec.id]
    seen: set[str] = set()
    for dist_name in candidates:
        key = dist_name.strip()
        if not key or key.lower() in seen:
            continue
        seen.add(key.lower())
        try:
            ver = importlib_metadata.version(key)
            if isinstance(ver, str):
                stripped = ver.strip()
                if stripped:
                    return stripped[:48]
        except importlib_metadata.PackageNotFoundError:
            continue
        except Exception:
            continue
    return None


def _probe_binary_version(binary_path: str) -> str | None:
    if not isinstance(binary_path, str) or not binary_path or "\x00" in binary_path:
        return None
    for flag in ("--version", "-v"):
        try:
            proc = subprocess.run(
                [binary_path, flag],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=0.75,
                check=False,
            )
            combined = f"{proc.stdout or ''}\n{proc.stderr or ''}".strip()
            match = _VERSION_TOKEN_RE.search(combined)
            if match:
                return match.group(1)[:48]
        except Exception:
            continue
    return None


def _is_executable_file(path: str) -> bool:
    if not isinstance(path, str) or not path or "\x00" in path:
        return False
    try:
        return os.path.isfile(path) and os.access(path, os.X_OK)
    except (OSError, ValueError):
        return False


def _safe_which(name: str) -> str | None:
    if not isinstance(name, str) or not name or "\x00" in name:
        return None
    try:
        return shutil.which(name)
    except (OSError, ValueError):
        return None


def _probe_binary_banner(binary_path: str) -> str:
    if not isinstance(binary_path, str) or not binary_path or "\x00" in binary_path:
        return ""
    try:
        proc = subprocess.run(
            [binary_path, "--version"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=0.75,
            check=False,
        )
        return f"{proc.stdout or ''}\n{proc.stderr or ''}".strip()
    except Exception:
        return ""


def _is_swift_language_compiler(banner: str) -> bool:
    lower = banner.lower()
    return any(
        tok in lower
        for tok in ("apple swift", "swiftlang", "swift-driver", "swift.org", "target:", "xcode-select")
    )


def _is_cosmological_swift(banner: str) -> bool:
    lower = banner.lower()
    return any(tok in lower for tok in ("swiftsim", "cosmolog", "hydrodynam", "swift - "))


def _validate_binary_identity(spec: BackendSpec, binary_path: str, *, from_env: bool) -> bool:
    if spec.id != "swift":
        return True
    banner = _probe_binary_banner(binary_path)
    if _is_swift_language_compiler(banner):
        return False
    base = os.path.basename(binary_path).lower()
    if not from_env and base == "swift" and not _is_cosmological_swift(banner):
        return False
    return True


def _is_safe_binary_name(bin_name: str) -> bool:
    return bool(
        isinstance(bin_name, str)
        and bin_name
        and "\x00" not in bin_name
        and os.path.sep not in bin_name
        and (os.altsep is None or os.altsep not in bin_name)
        and bin_name not in (".", "..")
    )


def _resolve_binary_executable(spec: BackendSpec) -> tuple[str | None, str | None]:
    """Locate a compiled external binary via env-var overrides, env bin dirs (e.g. HEADAS), or PATH."""
    env_candidates = tuple(v for v in ((spec.env_var,) if spec.env_var else ()) + spec.env_vars if v)
    for env_var in env_candidates:
        env_val = os.environ.get(env_var, "").strip()
        if not env_val or "\x00" in env_val:
            continue
        if _is_executable_file(env_val):
            if _validate_binary_identity(spec, env_val, from_env=True):
                return env_val, _probe_binary_version(env_val) or "installed"
            continue
        if os.path.sep not in env_val and (os.altsep is None or os.altsep not in env_val):
            resolved = _safe_which(env_val)
            if resolved and _validate_binary_identity(spec, resolved, from_env=True):
                return resolved, _probe_binary_version(resolved) or "installed"

    raw_bin_names = spec.binary_names or ((spec.id,) if spec.kind == "binary" else ())
    bin_names = tuple(name for name in raw_bin_names if _is_safe_binary_name(name))
    for dir_var in spec.env_bin_dirs:
        root = os.environ.get(dir_var, "").strip()
        if not root or "\x00" in root:
            continue
        for bin_name in bin_names:
            candidate = os.path.join(root, "bin", bin_name)
            if _is_executable_file(candidate) and _validate_binary_identity(spec, candidate, from_env=True):
                return candidate, _probe_binary_version(candidate) or "installed"

    for bin_name in bin_names:
        found = _safe_which(bin_name)
        if found and _validate_binary_identity(spec, found, from_env=False):
            return found, _probe_binary_version(found) or "installed"

    return None, None


def probe_spec(spec: BackendSpec) -> dict[str, Any]:
    installed = False
    version: str | None = None
    binary_path: str | None = None

    if spec.kind == "binary":
        found_bin, bin_ver = _resolve_binary_executable(spec)
        if found_bin:
            installed = True
            binary_path = found_bin
            version = bin_ver
        elif spec.allow_python_fallback and spec.import_name:
            try:
                if importlib.util.find_spec(spec.import_name) is not None:
                    installed = True
                    version = _lookup_dist_version(spec) or "installed"
            except Exception:
                pass
    else:
        found_spec = None
        for mod_name in (spec.import_name, *spec.alt_import_names):
            if not mod_name:
                continue
            try:
                found_spec = importlib.util.find_spec(mod_name)
            except Exception:
                found_spec = None
            if found_spec is not None:
                break
        py_installed = found_spec is not None
        py_version = (_lookup_dist_version(spec) or "installed") if py_installed else None

        bin_path: str | None = None
        bin_version: str | None = None
        if spec.binary_names or spec.env_var or spec.env_vars or spec.env_bin_dirs:
            bin_path, bin_version = _resolve_binary_executable(spec)

        binary_path = bin_path
        installed = py_installed or (bin_path is not None)
        version = py_version if py_installed else bin_version

    return {
        "id": spec.id,
        "toolkit_id": spec.toolkit_id,
        "name": spec.name,
        "category": spec.category,
        "kind": spec.kind,
        "import_name": spec.import_name,
        "pip_package": spec.pip_package,
        "binary_name": spec.binary_names[0] if spec.binary_names else None,
        "binary_path": binary_path,
        "installed": installed,
        "version": version,
        "min_version": spec.min_version,
        "supported_extensions": list(spec.supported_extensions),
        "mode": "auto",
        "effective_mode": "upstream" if installed else "preview",
        "engine": "upstream" if installed else "builtin_rust",
        "install_cmd": spec.install_cmd,
        "upgrade_cmd": spec.upgrade_cmd,
        "mamba_cmd": spec.mamba_cmd,
    }


def probe_all(package_filter: str | None = None) -> dict[str, Any]:
    t0 = time.monotonic()
    env_type, env_name = detect_env_info()
    specs = BACKEND_CATALOG
    needle = package_filter.strip().lower() if isinstance(package_filter, str) else ""
    if needle:
        specs = tuple(
            s
            for s in BACKEND_CATALOG
            if s.id.lower() == needle or s.toolkit_id.lower() == needle
        )

    packages = [probe_spec(spec) for spec in specs]
    installed_count = sum(1 for p in packages if p["installed"])
    toolkit_ids = {s.toolkit_id for s in BACKEND_CATALOG if s.toolkit_id != "core"}
    duration_ms = max(0, int(round((time.monotonic() - t0) * 1000.0)))

    return {
        "ok": True,
        "python_version": ".".join(str(x) for x in sys.version_info[:3]),
        "python_executable": sys.executable,
        "env_type": env_type,
        "env_name": env_name,
        "probe_duration_ms": duration_ms,
        "total_packages": len(packages),
        "installed_packages": installed_count,
        "toolkit_count": len(toolkit_ids),
        "packages": packages,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Probe active Python environment for HaloSight upstream astrophysics backends."
    )
    parser.add_argument(
        "--package",
        default=None,
        help="Optional package or toolkit ID to probe individually.",
    )
    parser.add_argument(
        "--pretty",
        action="store_true",
        help="Pretty-print JSON output.",
    )
    args = parser.parse_args(argv)
    payload = probe_all(package_filter=args.package)
    if args.pretty:
        print(json.dumps(payload, indent=2, sort_keys=False, allow_nan=False))
    else:
        print(json.dumps(payload, separators=(",", ":"), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
