"""Scaffold check: the API package imports and can see the core package."""

import extraschool_api
import extraschool_core


def test_package_imports() -> None:
    assert extraschool_api.__version__ == "0.0.0"


def test_core_is_importable_from_api() -> None:
    assert extraschool_core.__version__ == "0.0.0"
