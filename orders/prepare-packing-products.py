"""Read the packing workbook without running Excel macros and prepare an import preview."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import posixpath
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

from PIL import Image, ImageChops, ImageOps, ImageStat

NS = {
    'm': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'xdr': 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing',
    'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
}


def normalize(value):
    return ' '.join(unicodedata.normalize('NFKC', value).split())


def match_key(value):
    return re.sub(r'\s+', '', normalize(value)).casefold()


def product_match_key(value):
    return re.sub(r'[ァ-ヶヽヾ]', lambda match: chr(ord(match[0]) - 0x60),
                  re.sub(r'[()\[\]{}【】「」『』〈〉《》〔〕]', '', match_key(value)))


PACKAGE_UNIT = r'(?:個|袋|本|ぱっく|ねっと|枚|箱|p|玉|片|かっぷ|せっと)'
COUNTED_PRODUCT = re.compile(r'([0-9]+' + PACKAGE_UNIT + r')(?:入り(?!口)|入(?!り|口))')


def product_name_key(value):
    return COUNTED_PRODUCT.sub(r'\1', product_match_key(value))


MEASURE = r'[0-9]+(?:\.[0-9]+)?(?:kg|mg|ml|cc|g|l|きろぐらむ|みりぐらむ|ぐらむ|みりりっとる|りっとる)'
PACKAGE_COUNT = re.compile(r'[0-9]{1,6}' + PACKAGE_UNIT)
COUNT_SUFFIX = r'(?:入り?|けーす)?'
COUNT_VALUE = r'([0-9]{1,6})' + PACKAGE_UNIT + '?' + COUNT_SUFFIX
CASE_COUNT = re.compile(COUNT_VALUE)
MEASURED_CASE_COUNT = re.compile(
    rf'(?:{MEASURE}{COUNT_VALUE}|([0-9]{{1,6}}){PACKAGE_UNIT}{COUNT_SUFFIX}{MEASURE})')


def product_case_count(case_format):
    value = re.sub(r'^1けーす[:：]?', '', product_match_key(case_format))
    parts = re.split(r'[×x*]', value)
    if len(parts) == 2:
        prefix, value = parts
        if re.fullmatch(MEASURE, value):
            prefix, value = value, prefix
        if not (re.fullmatch(MEASURE, prefix) or PACKAGE_COUNT.fullmatch(prefix)):
            return None
    elif len(parts) == 1:
        match = MEASURED_CASE_COUNT.fullmatch(value)
        if match:
            return int(match[1] or match[2]) or None
    else:
        return None
    match = CASE_COUNT.fullmatch(value)
    return (int(match[1]) or None) if match else None


def cell_text(element):
    # Read the displayed text and rich-text runs, excluding Excel's phonetic annotations.
    if element is None:
        return ''
    namespace = '{' + NS['m'] + '}'
    parts = []
    for child in element:
        if child.tag == namespace + 't':
            parts.append(child.text or '')
        elif child.tag == namespace + 'r':
            parts.append(child.findtext('m:t', '', NS))
    return ''.join(parts)


def links(book, entry):
    folder, name = posixpath.split(entry)
    path = posixpath.join(folder, '_rels', name + '.rels')
    if path not in book.namelist():
        return {}
    return {
        rel.attrib['Id']: (rel.attrib['Type'].rsplit('/', 1)[-1],
                           posixpath.normpath(posixpath.join(folder, rel.attrib['Target'])).lstrip('/'))
        for rel in ET.fromstring(book.read(path))
        if rel.get('TargetMode') != 'External'
    }


def photos(book, entry):
    for kind, path in links(book, entry).values():
        if kind != 'drawing':
            continue
        related = links(book, path)
        for anchor in ET.fromstring(book.read(path)):
            row = anchor.findtext('xdr:from/xdr:row', None, NS)
            col = anchor.findtext('xdr:from/xdr:col', None, NS)
            ref = anchor.find('xdr:pic/xdr:blipFill/a:blip', NS)
            if row is None or col is None or ref is None or not 1 <= int(col) <= 4:
                continue
            rel = related.get(ref.get(f'{{{NS["r"]}}}embed'))
            if rel and rel[0] == 'image' and rel[1].startswith('xl/media/'):
                yield int(row) + 1, rel[1]


def read_photo(book, path, cache):
    if path not in cache:
        with Image.open(io.BytesIO(book.read(path))) as original:
            original = ImageOps.exif_transpose(original).convert('RGBA')
            rgb = Image.new('RGB', original.size, 'white')
            rgb.paste(original, mask=original.getchannel('A'))
            digest = hashlib.sha256(str(rgb.size).encode() + rgb.tobytes()).hexdigest()
            rgb.thumbnail((800, 800))
            sample = rgb.resize((128, 128), Image.Resampling.LANCZOS).convert('YCbCr')
            signature = rgb.width / rgb.height, sample.split()
            out = io.BytesIO()
            rgb.save(out, 'JPEG', quality=86, optimize=True)
            cache[path] = digest, base64.b64encode(out.getvalue()).decode('ascii'), signature
    return cache[path]


def matches_brightness(left, right):
    ratio_a, (luma_a, blue_a, red_a) = left
    ratio_b, (luma_b, blue_b, red_b) = right
    if abs(ratio_a - ratio_b) / max(ratio_a, ratio_b) > 0.075:
        return False
    for a, b in [(blue_a, blue_b), (red_a, red_b)]:
        if ImageStat.Stat(ImageChops.difference(a, b)).mean[0] > 2.5:
            return False
    a, b = luma_a.tobytes(), luma_b.tobytes()
    mean_a, mean_b = sum(a) / len(a), sum(b) / len(b)
    variance = sum((value - mean_a) ** 2 for value in a)
    if variance < len(a) * 100:
        return False
    gain = sum((x - mean_a) * (y - mean_b) for x, y in zip(a, b)) / variance
    if not 0.65 <= gain <= 1.5:
        return False
    offset = mean_b - gain * mean_a
    corrected = luma_a.point([max(0, min(255, round(gain * x + offset))) for x in range(256)])
    difference = ImageChops.difference(corrected, luma_b)
    if ImageStat.Stat(difference).mean[0] > 3 or sum(difference.histogram()[14:]) > len(a) * 0.05:
        return False
    # Compare smaller areas too, so a localized label change is not averaged away.
    return all(
        ImageStat.Stat(difference.crop((x, y, x + 16, y + 16))).mean[0] <= 15
        for y in range(0, 128, 16) for x in range(0, 128, 16)
    )


def group_brightness_variants(choices, families):
    canonical = set()
    for digest, signature in choices.items():
        for family in families:
            if digest in family or all(matches_brightness(signature, existing) for existing in family.values()):
                break
        else:
            family = {}
            families.append(family)
        family.setdefault(digest, signature)
        canonical.add(next(iter(family)))
    return canonical


def case_formats(normalized):
    shipping = r'大箱|バンド|[0-9]+\s*ケース\s*(?:まで|で)\s*1\s*個口'
    formats = set()
    for line in normalized.splitlines():
        line = re.sub(r'\([^()]*(?:' + shipping + r')[^()]*\)(?:[ァ-ヺ]+)?\s*$', '', line)
        case = normalize(re.split(shipping, line, maxsplit=1)[0]).strip(' (、,')
        if case:
            formats.add(case)
    return formats


def case_values(raw):
    # Different descriptions can represent the same count; don't infer a count from conflicting alternatives.
    normalized = unicodedata.normalize('NFKC', raw)
    formats = case_formats(normalized)
    counts = {product_case_count(value) for value in formats}
    size = next(iter(counts)) if len(counts) == 1 else None
    format_keys = {product_match_key(value) for value in formats}
    case_format = min(formats, key=lambda value: (len(value), value)) if size or len(format_keys) == 1 else ''
    limits = {int(v) for v in re.findall(r'(\d{1,6})\s*ケース\s*(?:まで|で)\s*1\s*個口', normalized)}
    limits.update(int(v) for v in re.findall(r'大箱\s*(\d{1,6})\s*ケース', normalized))
    methods = {}
    for label, method in [('大箱', 'outer_box'), ('バンド', 'band')]:
        tagged = {int(v) for v in re.findall(label + r'[\s:：はで(]*(\d{1,6})\s*ケース', normalized)}
        if tagged - {0}:
            methods[method] = tagged - {0}
    limits.update(value for values in methods.values() for value in values)
    return case_format, size, limits - {0}, methods


def group_unpictured(group):
    if () not in group or len(group) != 2:
        return
    target = next(item for images, item in group.items() if images)
    if not target['photo']:
        return
    item = group.pop(())
    target['sources'].update(item['sources'])


def packing_variants(sources, customer_packing):
    variants = {}
    for source in sorted(sources):
        packing = customer_packing[source]
        identity = (packing['pack_size'], product_match_key(packing['case_format']))
        variant = variants.setdefault(identity, {
            'pack_size': packing['pack_size'], 'case_format': packing['case_format'], 'sources': [],
        })
        variant['sources'].append(source)
    unknown = (None, '')
    if unknown in variants and len(variants) == 2:
        missing = variants.pop(unknown)
        next(iter(variants.values()))['sources'].extend(missing['sources'])
    for variant in variants.values():
        limits = sorted({limit for source in variant['sources']
                         for limit in customer_packing[source]['parcel_case_limit_candidates']})
        variant['parcel_case_limit'] = limits[0] if len(limits) == 1 else None
        variant['parcel_case_limit_candidates'] = limits
    return sorted(variants.items(), key=lambda entry: (
        entry[0][0] is None, entry[0][0] or 0, not entry[0][1], entry[0][1]))


def shipping_carrier(value):
    value = normalize(value)
    carriers = [name for term, name in (
        ('福山', '福山通運'), ('佐川', '佐川急便'), ('ヤマト', 'ヤマト運輸'),
        ('ゆうパック|日本郵便', '日本郵便'),
    ) if re.search(term, value)]
    return carriers[0] if len(carriers) == 1 else None


def extract(workbook):
    groups, pictures, cache = {}, {}, {}
    photo_families = {}
    customer_packing = {}
    records = []
    confirmed_photos = {}
    with zipfile.ZipFile(workbook) as book:
        strings = [cell_text(e) for e in ET.fromstring(book.read('xl/sharedStrings.xml'))]
        paths = links(book, 'xl/workbook.xml')
        sheets = ET.fromstring(book.read('xl/workbook.xml')).findall('m:sheets/m:sheet', NS)
        for sheet in sheets:
            title = sheet.get('name', '')
            if sheet.get('state', 'visible') != 'visible' or title.startswith(('★', '△')):
                continue
            _, path = paths[sheet.attrib[f'{{{NS["r"]}}}id']]
            cells = {}
            for cell in ET.fromstring(book.read(path)).findall('.//m:c', NS):
                value = cell.findtext('m:v', '', NS)
                if cell.get('t') == 's' and value:
                    value = strings[int(value)]
                elif cell.get('t') == 'inlineStr':
                    value = cell_text(cell.find('m:is', NS))
                cells[cell.attrib['r']] = value
            blocks = sorted(int(addr[1:]) for addr, value in cells.items()
                            if re.fullmatch(r'F\d+', addr) and match_key(value) == '商品名')
            sheet_photos = list(photos(book, path))
            for index, row in enumerate(blocks):
                name = normalize(cells.get(f'G{row}', ''))
                if not name:
                    continue
                end = min(row + 8, blocks[index + 1] - 2) if index + 1 < len(blocks) else row + 8
                raw = next((cells.get(f'G{r}', '') for r in range(row + 1, end + 1)
                            if match_key(cells.get(f'F{r}', '')) == '1ケース'), '')
                instructions = {match_key(cells.get(f'F{r}', '')): cells.get(f'G{r}', '').strip()
                                for r in range(row + 1, end + 1)}
                shipping = instructions.get('配送方法', '')
                case_format, size, limits, methods = case_values(raw)
                source = f'{title}!G{row}'
                # The merged photo area B:E stores its text in the upper-left cell on the product row.
                label = product_match_key(cells.get(f'B{row}', ''))
                customer_packing[source] = {
                    'client_source_name': title, 'source': source, 'source_product_name': name,
                    'client_name': normalize(cells.get('B2', '')) or title,
                    'delivery_slip': instructions.get('納品書', ''),
                    'carrier_name': shipping_carrier(shipping), 'shipping_instructions': shipping,
                    'handling_notes': instructions.get('注意事項', ''),
                    'photo_edition': label if label in ('新', '旧') else None,
                    'case_format': case_format, 'pack_size': size,
                    'parcel_case_limit': next(iter(limits)) if len(limits) == 1 else None,
                    'parcel_case_limit_candidates': sorted(limits),
                    'packing_limits': {method: sorted(values) for method, values in methods.items()},
                    'raw': raw.strip(),
                }
                choices = {}
                near_name = set()
                for picture_row, picture_path in sheet_photos:
                    if row - 1 <= picture_row <= end:
                        try:
                            digest, encoded, signature = read_photo(book, picture_path, cache)
                        except (OSError, ValueError):
                            continue
                        choices[digest] = signature
                        pictures[digest] = encoded
                        if abs(picture_row - row) <= 1:
                            near_name.add(digest)
                name_identity = product_name_key(name)
                families = photo_families.setdefault(name_identity, [])
                matched_photos = group_brightness_variants(choices, families)
                near_photos = group_brightness_variants({digest: choices[digest] for digest in near_name}, families)
                if len(matched_photos) == 1:
                    confirmed_photos.setdefault(name_identity, set()).update(matched_photos)
                records.append((source, name, name_identity, matched_photos, near_photos))
    for source, name, name_identity, matched_photos, near_photos in records:
        # A nearby photo confirmed for the same product elsewhere takes precedence over images farther down the sheet.
        if len(matched_photos) > 1 and len(near_photos) == 1 and near_photos <= confirmed_photos.get(name_identity, set()):
            matched_photos = near_photos
        photo = next(iter(matched_photos)) if len(matched_photos) == 1 else None
        edition = customer_packing[source]['photo_edition']
        group = groups.setdefault((name_identity, edition), {})
        photo_identity = tuple(sorted(matched_photos))
        item = group.setdefault(photo_identity, {'name': name, 'photo': photo, 'sources': set()})
        item['sources'].add(source)
    for (name_identity, edition), group in groups.items():
        if edition is not None:
            continue
        for images, item in list(group.items()):
            if len(images) != 1:
                continue
            candidates = [groups.get((name_identity, label), {}).get(images) for label in ('新', '旧')]
            matches = [candidate for candidate in candidates if candidate is not None]
            if len(matches) == 1:
                matches[0]['sources'].update(item['sources'])
                del group[images]
    products = []
    for (name_identity, edition), group in groups.items():
        group_unpictured(group)
        for images, item in group.items():
            photo_identity = list(images) if len(images) > 1 else item['photo']
            identity = [name_identity, edition, photo_identity]
            original_key = hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()
            for index, (packing_key, packing) in enumerate(packing_variants(item['sources'], customer_packing)):
                product = {**item, **packing}
                product['key'] = original_key if index == 0 else hashlib.sha256(
                    json.dumps([*identity, *packing_key], ensure_ascii=False).encode()).hexdigest()
                if len(images) == 2:
                    product['photo'], product['photo_2'] = images
                if edition:
                    product.update(photo_edition=edition, notes=edition)
                for source in product['sources']:
                    customer_packing[source].update(product_key=product['key'], product_name=product['name'])
                products.append(product)
    used = {item.get(slot) for item in products for slot in ('photo', 'photo_2')} - {None}
    return ({'version': 1, 'products': products, 'photos': {key: pictures[key] for key in used}},
            {'version': 1, 'client_products': list(customer_packing.values())})


def client_manifest(customer_packing):
    clients = {}
    for row in customer_packing['client_products']:
        client = clients.setdefault(match_key(row['client_name']), {
            'name': row['client_name'], 'products': {},
        })
        entries = client['products'].setdefault(row['product_key'], [])
        entries.append(row)
    result = []
    for client in clients.values():
        products = []
        for key, entries in client['products'].items():
            source_values = lambda field: list(dict.fromkeys(row[field] for row in entries if row[field]))
            carriers = source_values('carrier_name')
            ambiguous = any(row['shipping_instructions'] and not row['carrier_name'] for row in entries)
            products.append({
                'product_key': key, 'name': entries[0]['product_name'],
                'carrier_name': carriers[0] if len(carriers) == 1 and not ambiguous else None,
                **{field: '\n'.join(source_values(field))
                   for field in ('delivery_slip', 'shipping_instructions', 'handling_notes')},
            })
        result.append({'name': client['name'], 'products': products})
    return {'version': 1, 'kind': 'orders-clients', 'clients': result}


def include_previous_keys(products, previous_paths):
    # Old candidates are aliases only if every source row belongs to the same new candidate.
    by_source = {source: item for item in products for source in item['sources']}
    for path in previous_paths:
        with path.open(encoding='utf-8-sig') as source:
            previous = json.load(source)
        for row in previous['products']:
            matches = [by_source.get(cell) for cell in row['sources']]
            if (matches and matches[0] is not None and all(item is matches[0] for item in matches)
                    and product_name_key(row['name']) == product_name_key(matches[0]['name'])
                    and row.get('photo_edition') == matches[0].get('photo_edition')
                    and row.get('pack_size') in (None, matches[0]['pack_size'])
                    and (not row.get('case_format') or product_match_key(row['case_format']) == product_match_key(matches[0]['case_format']))):
                item = matches[0]
                if row['key'] != item['key']:
                    item.setdefault('legacy_keys', set()).add(row['key'])
                if row.get('legacy_keys'):
                    item.setdefault('legacy_keys', set()).update(key for key in row['legacy_keys'] if key != item['key'])
    for item in products:
        if 'legacy_keys' in item:
            item['legacy_keys'] = sorted(item['legacy_keys'])


if __name__ == '__main__':
    args = argparse.ArgumentParser()
    args.add_argument('workbook', type=Path)
    args.add_argument('output', type=Path)
    args.add_argument('--customer-output', type=Path, help='Export customer-specific packing separately')
    args.add_argument('--client-import-output', type=Path, help='Export an order-management client import file')
    args.add_argument('--previous', action='append', type=Path, default=[],
                      help='Earlier JSON generated from the same workbook snapshot (repeatable)')
    options = args.parse_args()
    result, customer_packing = extract(options.workbook)
    include_previous_keys(result['products'], options.previous)
    with options.output.open('x', encoding='utf-8') as output:
        json.dump(result, output, ensure_ascii=False, separators=(',', ':'))
    if options.customer_output:
        with options.customer_output.open('x', encoding='utf-8') as output:
            json.dump(customer_packing, output, ensure_ascii=False, separators=(',', ':'))
    if options.client_import_output:
        with options.client_import_output.open('x', encoding='utf-8') as output:
            json.dump(client_manifest(customer_packing), output, ensure_ascii=False, separators=(',', ':'))
    products = result['products']
    print(f"Source rows: {sum(len(item['sources']) for item in products)}; candidates: {len(products)}; "
          f"missing or ambiguous photos: {sum(not item['photo'] for item in products)}")
