"""Bound option catalogs without ever shortening an employer's option label."""
import json
import re

MAX_OPTION_LENGTH = 4000  # UTF-16 units, matching the server validation.
MAX_CATALOG_BYTES = 24000


def choice_catalog(values, limit=100, truncated=False):
    options=[];size=2
    for value in values:
        if not isinstance(value,str):
            truncated=True;continue
        label=re.sub(r'\s+',' ',value).strip()
        if not label:continue
        try:
            encoded=json.dumps(label,ensure_ascii=False).encode('utf-8')
            units=len(label.encode('utf-16-le'))//2
        except UnicodeError:
            truncated=True;continue
        if units>MAX_OPTION_LENGTH or len(options)>=limit or size+len(encoded)+1>MAX_CATALOG_BYTES:
            truncated=True;continue
        options.append(label);size+=len(encoded)+1
    return options,bool(truncated)
