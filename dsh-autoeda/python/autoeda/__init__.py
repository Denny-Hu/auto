"""autoeda - an LLM-friendly KiCad schematic sidecar.

The package is a small, dependency-free Python toolkit that turns JSON design
documents into ``.kicad_sch`` files and checks / exports them with ``kicad-cli``.
It is driven through ``python -m autoeda <action>`` by the DeepSeek Harness
plugin in ``dsh-autoeda/lib/index.js``.
"""
from .design import DesignError, generate_schematic, normalize_design
from .kicad_cli import KiCadCli, KiCadCliError
from .kicad_gui import KiCadGui, KiCadGuiError, refresh_kicad_schematic
from .schematic import Schematic, SchematicError
from .symbols import LibraryError, SymbolLibraries

__version__ = "0.1.0"

__all__ = [
    "__version__", "DesignError", "generate_schematic", "normalize_design",
    "KiCadCli", "KiCadCliError", "KiCadGui", "KiCadGuiError", "refresh_kicad_schematic",
    "Schematic", "SchematicError", "LibraryError", "SymbolLibraries",
]
