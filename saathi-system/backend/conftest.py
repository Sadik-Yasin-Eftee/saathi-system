"""
Pytest configuration. Adds the backend root to sys.path so test files can
do `from app.* import ...` without the project being pip-installed.
"""

import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
