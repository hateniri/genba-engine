"""Regenerate the decode oracle from the synthetic SDK cloud using laspy[lazrs]."""
import json
from pathlib import Path

import laspy

root = Path(__file__).resolve().parents[1]
cloud = laspy.read(root / 'sdk/fixtures/projected.copc.laz')
points = sorted(zip(map(float, cloud.x), map(float, cloud.y), map(float, cloud.z)))
indices = (0, len(points) // 2, len(points) - 1)
oracle = {f'point{index}': points[index] for index in indices}
(root / 'tests/v2/fixtures.json').write_text(json.dumps(oracle, indent=2) + '\n', encoding='utf-8')
