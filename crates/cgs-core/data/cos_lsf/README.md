# HST/COS FUV line spread functions

Source: STScI, COS "Spectral Resolution" page,
https://www.stsci.edu/hst/instrumentation/cos/performance/spectral-resolution
(theoretical LSFs from the Code V optical model, validated on COS data; see COS ISR 2018-07).

| File | Original | sha256 of original |
| :--- | :--- | :--- |
| `G130M_1291_LP4.txt` | `aa_LSFTable_G130M_1291_LP4_cn.dat` | `f9a3781859906e51807c2e3afd1c160223c4908b48514daeb13b5149a8e42c77` |
| `G160M_1611_LP4.txt` | `aa_LSFTable_G160M_1611_LP4_cn.dat` | `d80b1778a58bf91ab5bd7ab6fc6df85cd8b9b15181cf396405f0725461169217` |

Format: the first line lists the column centre wavelengths in Å; the 321 rows below are the LSF
at COS FUV pixel offsets -160 to +160 (dispersion direction), each column normalised to unit sum.
Reduction: every 4th 5 Å column of the original (plus the last column), values rounded to
5 significant figures. Pixel scale from the COS Instrument Handbook, Table 5.1:
G130M 9.97 mÅ/pixel, G160M 12.23 mÅ/pixel.
