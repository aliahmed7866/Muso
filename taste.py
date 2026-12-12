"""Optional on-device mix preferences. No account, playback log or network access."""
from functools import lru_cache
import hashlib
import json
import math
from pathlib import Path
import re
import unicodedata


def normal(value):
    return ''.join(c for c in unicodedata.normalize('NFKD', (value or '').casefold()) if c.isalnum())


def artist_key(value):
    return hashlib.sha256(normal(value).encode()).hexdigest()[:20]


class Sound:
    def __init__(self, data):
        if not isinstance(data, dict) or data.get('version') != 1 or not 1 <= len(data['styles']) <= 6:
            raise ValueError('Invalid sound profile')
        self.styles = {}
        self.tags = {}
        for item in data['styles']:
            code = item['id']
            if (not re.fullmatch('[a-z]{1,16}', code) or code in self.styles or code == 'auto'
                    or type(item['weight']) not in (int, float) or not 0 < item['weight'] <= 1000
                    or not all(isinstance(item[k], str) and 0 < len(item[k]) <= 48
                               and item[k].isprintable() for k in ('label', 'query'))
                    or not isinstance(item['tags'], list) or len(item['tags']) > 32):
                raise ValueError('Invalid style')
            self.styles[code] = item
            for tag in item['tags'] + [item['label']]:
                if not isinstance(tag, str) or not normal(tag) or len(tag) > 48:
                    raise ValueError('Invalid style tag')
                self.tags[normal(tag)] = code
        self.artists = data['artists']
        if not isinstance(self.artists, dict) or len(self.artists) > 1000:
            raise ValueError('Invalid artist table')
        for key, (code, power) in self.artists.items():
            if (not re.fullmatch('[a-f0-9]{20}', key) or code not in self.styles
                    or type(power) not in (int,float) or not 0 < power <= 1):
                raise ValueError('Invalid artist match')
        self.peak = max(s['weight'] for s in self.styles.values())

    def summary(self):
        return [dict(id=k, label=v['label'], strength=round(100*v['weight']/self.peak))
                for k,v in self.styles.items()]

    @lru_cache(maxsize=2048)
    def match(self, artist, genre):
        # Try the complete name before splitting collaborations to keep band names intact.
        name = re.sub(r'\s*(?:- Topic|VEVO| Official)$', '', artist, flags=re.I).strip()
        for candidate in (name, *re.split(r'\s*(?:,|;|·|\s(?:feat\.?|ft\.?|featuring|x)\s)\s*', name, maxsplit=4, flags=re.I)):
            found = self.artists.get(artist_key(candidate))
            if found:
                return found
        for tag in (genre, *re.split(r'[,;/|]', genre, maxsplit=6)):
            code = self.tags.get(normal(tag))
            if code:
                return code, 0
        return '', 0

    def affinity(self, artist, genre, config):
        if config.get('profile_mode') == 'off':
            return '', 0
        code, power = self.match(artist or '', genre or '')
        if not code:
            return '', 0
        bias = .22 + .48 * self.styles[code]['weight'] / self.peak + power
        focus = config.get('profile_focus')
        if focus in self.styles:
            bias *= 2.4 if focus == code else .42
        if config.get('profile_mode') == 'strong':
            bias *= 1.7
        return code, round(bias, 3)

    def annotate(self, rows, config):
        if config.get('profile_mode') == 'off':
            return
        for row in rows:
            code, score = self.affinity(row['artist'], row['genre'], config)
            if score:
                row['sound'], row['affinity'] = code, score

    def searches(self, rng, config):
        # Weighted sampling without replacement keeps quieter styles in rotation.
        def priority(code):
            return -math.log(max(rng.random(), 1e-12)) / self.styles[code]['weight']
        options = sorted(self.styles, key=priority)
        focus = config.get('profile_focus')
        if focus in options:
            options.remove(focus)
            options.insert(0, focus)
        return [self.styles[code]['query'] for code in options[:4]]


def load(assets, root):
    """Use only a valid private asset. Keep it across later generic APK upgrades."""
    bundled, saved = Path(assets) / 'sound.json', Path(root) / 'sound.json'
    for src in (bundled, saved):
        try:
            if src.stat().st_size > 128 * 1024:
                continue
            raw = src.read_bytes()
            profile = Sound(json.loads(raw))
        except (OSError, TypeError, KeyError, ValueError, AttributeError):
            continue
        if src == bundled:
            try:
                if not saved.exists() or saved.read_bytes() != raw:
                    temp = saved.with_suffix('.tmp')
                    temp.write_bytes(raw)
                    temp.replace(saved)
            except OSError:
                pass  # The packaged copy is sufficient even if storage is full.
        return profile
    return None
