"""Fail closed on missing setup outputs, missing jobs, failures and unexpected skips."""
import argparse
import json
import os
from ci_filter import AREAS

def expected_jobs(outputs):
    flags = {}
    for key in (*AREAS, 'heavy', 'full', 'large'):
        if outputs.get(key) not in ('true', 'false'):
            raise ValueError(f'Missing or invalid setup output: {key}')
        flags[key] = outputs[key] == 'true'
    full = flags['full']
    if full and not flags['large']:
        raise ValueError('Full verification must include large tests')
    versions = ['3.10', '3.11', '3.12', '3.13'] if full else ['3.10', '3.13']
    if json.loads(outputs['python-versions']) != versions:
        raise ValueError('Unexpected Python matrix')
    contract_tests = json.loads(outputs['contract-tests'])
    if not isinstance(contract_tests, list) or (flags['contracts'] and (not contract_tests)):
        raise ValueError('Missing contract test selection')
    areas = ('python', 'ts', 'contracts')
    if flags['heavy'] != any((flags[area] for area in areas)):
        raise ValueError('Inconsistent heavy output')
    if full and (not all((flags[area] for area in areas))):
        raise ValueError('Incomplete full selection')
    expected = {
        'ci-light': not flags['heavy'],
        'test': full,
        'python-wrapper-smoke': flags['python'] and not full,
        'ts-tests': flags['ts'] or full,
        'contracts': flags['contracts'] and not full,
    }
    return expected

def verify(needs):
    if needs.get('setup', {}).get('result') != 'success':
        raise ValueError('Setup did not succeed')
    expected = expected_jobs(needs['setup']['outputs'])
    if set(needs) != {'setup', *expected}:
        raise ValueError('Missing or unaccounted validation jobs')
    for job, selected in expected.items():
        result = needs[job]['result']
        if result != ('success' if selected else 'skipped'):
            raise ValueError(f"{job}: expected {('success' if selected else 'skipped')}, got {result}")
if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    args = parser.parse_args()
    verify(json.loads(os.environ['CI_NEEDS']))
    print('All selected validation jobs succeeded.')
