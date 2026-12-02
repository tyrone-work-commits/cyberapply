"""Respect real text controls without silently truncating applicant answers."""
import re

TEXT_TYPES={'text','textarea','email','tel','url','number','search','date'}

def units(value):
    return len(value.encode('utf-16-le'))//2

def prepare_text(field,answer):
    value=str(answer['value'])
    if field.get('type')=='textarea':value=value.replace('\r\n','\n').replace('\r','\n')
    elif field.get('type') in {'text','search'}:value=re.sub(r'[\r\n]+',' ',value)
    limit=field.get('maxLength')
    if not isinstance(limit,int) or isinstance(limit,bool) or limit<0 or units(value)<=limit:return value,''
    # Only generated prose may be shortened, and only at a complete sentence.
    # Confirmed/library/Profile/CV facts are never silently clipped or rewritten.
    if answer.get('source')=='cv_and_job' and answer.get('automatic') is True:
        fitted=''
        for match in re.finditer(r'[.!?](?=\s|$)',value):
            candidate=value[:match.end()].strip()
            if units(candidate)>limit:break
            fitted=candidate
        if fitted:return fitted,''
    return None,f'This employer field allows at most {limit} characters. Shorten this answer in CyberApply; the original saved answer has been retained and was not silently truncated.'
