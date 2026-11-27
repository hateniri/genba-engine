"""Create a local synthetic package for checking plugins in the static viewer."""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from package_format import create_package


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    fixtures = ROOT / 'sdk' / 'fixtures'
    result = json.loads((fixtures / 'volume.json').read_text())
    design = fixtures / 'design.landxml'
    create_package(args.output, folder=fixtures, design=design, results=[result])


if __name__ == '__main__':
    main()
