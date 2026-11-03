"""Scaffold check: the workspace resolves and the package imports."""

import extraschool_core


def test_package_imports() -> None:
    assert extraschool_core.__version__ == "0.0.0"
