#!/usr/bin/env python3
"""Reads the files of tools/colour-check.mjs (out/colour/) with Pillow and LittleCMS, readers that are not ours (phase C3).

    python -I -B tools/colour-check.py [out/colour]

Every 8-bit file must carry a profile LittleCMS accepts, and its picture, converted by it to LittleCMS's own sRGB, must be
the sRGB picture of the same render: within two levels for a PNG and a TIFF (both are rounded to 8 bits), and on average
within one for a JPEG. The files Pillow does not decode in full (RGB of 16 bits) are only asked for their profile. Pillow is
not a dependency of the project: without it this script says so and stops.
"""

import io
import os
import sys

try:
    from PIL import Image, ImageChops, ImageCms, ImageStat
except ImportError:
    sys.exit('Pillow is not installed: nothing was checked')

folder = sys.argv[1] if len(sys.argv) > 1 else os.path.join('out', 'colour')
failed = 0


def check(name, ok, detail):
    global failed
    failed += 0 if ok else 1
    print(('ok  ' if ok else 'FAIL'), name, detail)


def opened(name):
    im = Image.open(os.path.join(folder, name))
    icc = im.info.get('icc_profile')
    return im, ImageCms.ImageCmsProfile(io.BytesIO(icc)) if icc else None


def shown(name):
    """The picture in sRGB, as LittleCMS converts it from the file's own profile, and the profile's description."""
    im, profile = opened(name)
    if profile is None:
        return None, None
    out = ImageCms.profileToProfile(im.convert('RGB'), profile, ImageCms.createProfile('sRGB'), renderingIntent=1, outputMode='RGB')
    return out, ImageCms.getProfileDescription(profile).strip()


def distance(a, b):
    d = ImageStat.Stat(ImageChops.difference(a, b))
    return max(hi for _, hi in d.extrema), sum(d.mean) / 3


for kind, ext, most in (('png8', 'png', 2), ('tiff8', 'tif', 2), ('jpeg', 'jpg', None)):
    reference = Image.open(os.path.join(folder, f'{kind}-SRGB.{ext}')).convert('RGB')
    for space in ('SRGB', 'DISPLAY_P3', 'ADOBE_RGB'):
        picture, name = shown(f'{kind}-{space}.{ext}')
        if picture is None:
            check(f'{kind}-{space}', False, 'no profile')
            continue
        top, mean = distance(picture, reference)
        raw = distance(Image.open(os.path.join(folder, f'{kind}-{space}.{ext}')).convert('RGB'), reference)
        check(f'{kind}-{space}', (top <= most if most else mean < 1) and (space == 'SRGB' or raw[0] > 8), f'"{name}": {top} levels at most, {mean:.3f} on average (without the profile {raw[0]}, {raw[1]:.3f})')

for name in sorted(os.listdir(folder)):
    if not name.startswith(('png16', 'tiff16')):
        continue
    _, profile = opened(name)
    check(name, profile is not None and ImageCms.isIntentSupported(profile, 1, ImageCms.Direction.INPUT) == 1, ImageCms.getProfileDescription(profile).strip() if profile else 'no profile')

sys.exit(1 if failed else 0)
