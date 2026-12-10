"""Encoded fixtures: missing deliverables fail; every format's ninth cut has pixel evidence."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from PIL import Image

SKILL = Path(__file__).resolve().parents[1]


class ReviewCoverage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(os.environ.get('MOTION_REVIEW_TEST_DIR') or tempfile.mkdtemp(prefix='motion-review-'))
        cls.complete = cls.root / 'complete'
        cls.missing = cls.root / 'missing'
        for root in (cls.complete, cls.missing):
            (root / 'renders').mkdir(parents=True)
            (root / 'review').mkdir()
            (root / 'timeline.json').write_text(json.dumps({'formats': ['16x9', '9x16'], 'duration': 3, 'fps': 30}))
            (root / 'review/cuts.json').write_text(json.dumps({fmt: [round(i * .2, 2) for i in range(1, 13)] for fmt in ['16x9', '9x16']}))
        for fmt, size in [('16x9', '1920x1080'), ('9x16', '1080x1920')]:
            dest = cls.complete / f'renders/draft_{fmt}.mp4'
            args = ['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', f'testsrc2=size={size}:rate=30:duration=3']
            if fmt == '9x16':
                args += ['-vf', "drawbox=color=magenta:t=fill:enable='eq(n,54)'"]
            subprocess.run(args + ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-pix_fmt', 'yuv420p',
                                  '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
                                  '-movflags', '+faststart', str(dest)], check=True, timeout=30)
        os.link(cls.complete / 'renders/draft_16x9.mp4', cls.missing / 'renders/draft_16x9.mp4')
        print('evidence:', cls.root)

    def review(self, root):
        script = os.environ.get('MOTION_REVIEW_SCRIPT', str(SKILL / 'scripts/review.py'))
        result = subprocess.run([os.sys.executable, script, 'test', '--draft'], cwd=root, capture_output=True, text=True, timeout=120)
        (root / 'review.log').write_text(result.stdout + '\n' + result.stderr)
        return result, json.loads((root / 'review/rtest/metrics.json').read_text())

    def test_missing_declared_format_fails(self):
        result, metrics = self.review(self.missing)
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue(any(g['level'] == 'FAIL' and g['check'] == 'formats' and '9x16' in g['msg'] for g in metrics['gates']))
        self.assertEqual(metrics['formats']['missing'], ['9x16'])

    def test_complete_set_and_late_portrait_cut(self):
        result, metrics = self.review(self.complete)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(metrics['formats']['missing'], [])
        for fmt in ['16x9', '9x16']:
            coverage = metrics['cut_coverage'][fmt]
            self.assertEqual(coverage['planned'], 12)
            self.assertEqual(coverage['rendered'], 12)
            self.assertEqual(len(coverage['strips']), 12)
        ninth = metrics['cut_coverage']['9x16']['strips'][8]
        self.assertEqual(ninth['at_s'], 1.8)
        frame_column = ninth['frames'].index(54)
        with Image.open(self.complete / 'review/rtest' / ninth['file']) as strip:
            red, green, blue = strip.convert('RGB').getpixel((6 + frame_column * (270 + 6) + 135, 6 + 22 + 240))
        self.assertGreater(red, 200)
        self.assertGreater(blue, 200)
        self.assertLess(green, 50)

    def test_outside_cuts_remain_in_coverage(self):
        root = self.root / 'outside'
        (root / 'renders').mkdir(parents=True)
        (root / 'review').mkdir()
        (root / 'timeline.json').write_text(json.dumps({'formats': ['16x9'], 'duration': 3, 'fps': 30}))
        (root / 'review/cuts.json').write_text(json.dumps({'16x9': [0, 1, 3, 4]}))
        os.link(self.complete / 'renders/draft_16x9.mp4', root / 'renders/draft_16x9.mp4')
        result, metrics = self.review(root)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        coverage = metrics['cut_coverage']['16x9']
        self.assertEqual(coverage['planned'], 4)
        self.assertEqual(coverage['rendered'], 1)
        self.assertEqual(coverage['skipped'], [0, 3, 4])
        self.assertTrue(any(g['level'] == 'WARN' and g['check'] == 'cuts' for g in metrics['gates']))

    def encode(self, dest, frames, size=(960, 540)):
        """frames: uint8 RGB arrays → a 30 fps draft MP4 with the tags review.py expects."""
        import numpy as np
        w, h = size
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}', '-r', '30', '-i', '-',
                        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22', '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709',
                        '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart', str(dest)],
                       input=np.stack(frames).tobytes(), check=True, timeout=60)

    def flicker(self, path):
        script = os.environ.get('MOTION_REVIEW_SCRIPT', str(SKILL / 'scripts/review.py'))
        return subprocess.run([os.sys.executable, script, '--flicker', str(path)], capture_output=True, text=True, timeout=120)

    def test_flicker_catches_glints_and_spares_a_slow_drift(self):
        # a slow drift (the frame barely changes) with and without a patch of glints that blink on alternate frames:
        # the shimmer a static contact sheet never shows
        import numpy as np
        rng = np.random.default_rng(7)
        base = np.full((540, 960, 3), 236, np.uint8); base[200:340, 300:660] = (60, 90, 140)
        mask = rng.random((80, 160)) < 0.25
        clean, glints = [], []
        for i in range(90):
            f = np.roll(base, i // 6, axis=1); clean.append(f)
            g = f.copy()
            if 30 <= i < 60:
                on = mask if i % 2 == 0 else (~mask & (rng.random((80, 160)) < 0.25))
                patch = g[230:310, 400:560].astype(int); patch[on] += 90; g[230:310, 400:560] = np.clip(patch, 0, 255)
            glints.append(g)
        self.encode(self.root / 'drift.mp4', clean)
        self.encode(self.root / 'glints.mp4', glints)
        quiet, loud = self.flicker(self.root / 'drift.mp4'), self.flicker(self.root / 'glints.mp4')
        self.assertEqual(quiet.returncode, 0, quiet.stderr)
        self.assertNotIn('WARN', quiet.stdout)
        self.assertIn('WARN         flicker', loud.stdout, loud.stdout + loud.stderr)
        interval = json.loads(loud.stdout.splitlines()[0])['intervals'][0]
        self.assertLess(abs(interval['from_s'] - 1.0), 0.5)
        self.assertLess(abs(interval['to_s'] - 2.0), 1.0)
        x0, y0, x1, y1 = interval['box']
        self.assertTrue(380 <= x0 and x1 <= 580 and 210 <= y0 and y1 <= 330, interval['box'])
        self.assertEqual(interval['frames_file'], 'flicker1_glints.jpg')   # the triplet lands next to the clip
        self.assertTrue((self.root / 'flicker1_glints.jpg').is_file())
        self.assertFalse(list(self.root.glob('flicker*_drift.jpg')))

    def test_flicker_spares_type_easing_in(self):
        # a line of type rising 10 px a frame on a still page: a pixel sees stroke, gap, stroke, so it brightens and darkens
        # in turn like a glint, and the page as a whole is nearly still. A shift explains it, so it is motion, not shimmer
        import numpy as np
        from PIL import Image, ImageDraw, ImageFont
        try: font = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', 90)
        except OSError: font = ImageFont.load_default(size=90)
        def page(y):
            im = Image.new('RGB', (960, 540), (17, 17, 17)); ImageDraw.Draw(im).text((300, y), 'Sh', font=font, fill=(245, 245, 245))
            return np.asarray(im)
        ys = [400] * 15 + [400 - 10 * i for i in range(30)] + [110] * 15
        self.encode(self.root / 'type.mp4', [page(y) for y in ys])
        out = self.flicker(self.root / 'type.mp4')
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertNotIn('WARN', out.stdout, out.stdout)

    def test_jump_right_before_a_cut_warns(self):
        import numpy as np
        root = self.root / 'precut'
        (root / 'renders').mkdir(parents=True)
        (root / 'review').mkdir()
        (root / 'timeline.json').write_text(json.dumps({'formats': ['16x9'], 'duration': 3, 'fps': 30}))
        (root / 'review/cuts.json').write_text(json.dumps({'16x9': [1.5]}))
        frames = []
        for i in range(90):
            f = np.full((1080, 1920, 3), 230 if i < 45 else 40, np.uint8)
            x = 300 + 2 * i if i != 43 else 900          # a card that jumps 500 px for one frame, two frames before the cut
            f[400:600, x:x + 300] = (200, 60, 40)
            frames.append(f)
        self.encode(root / 'renders/draft_16x9.mp4', frames, (1920, 1080))
        result, metrics = self.review(root)
        self.assertTrue(any(p['cut_s'] == 1.5 for p in metrics['cut_edge_pops']), metrics['cut_edge_pops'])
        self.assertTrue(any(g['check'] == 'pops' and 'before the cut' in g['msg'] for g in metrics['gates']))


if __name__ == '__main__':
    unittest.main()
