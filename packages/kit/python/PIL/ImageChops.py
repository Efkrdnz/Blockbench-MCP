import numpy as np
from .Image import Image
def darker(a, b): return Image(np.minimum(a.a, b.a), a.mode)
def lighter(a, b): return Image(np.maximum(a.a, b.a), a.mode)
def multiply(a, b): return Image((a.a.astype(np.uint16) * b.a // 255).astype(np.uint8), a.mode)
