# -*- coding: utf-8 -*-
"""Módulo Core: Constantes y Parámetros Normativos de E.060 / ACI 318."""

# Varillas comerciales del Perú (NTP 341.031 / ASTM A615): área (cm²) y diámetro (cm) nominales. Única tabla del programa:
# todos los módulos la leen y desktop_app/src/engine/aceros.ts es su copia (tests/test_aceros_unicos.py las compara). El
# área de una barra siempre sale de aquí, nunca de π·d²/4.
TABLA_ACEROS = {
    '1/4"':   {'area': 0.320,  'diam': 0.635, 'nom': '1/4"'},
    '3/8"':   {'area': 0.710,  'diam': 0.950, 'nom': '3/8"'},
    '12mm':   {'area': 1.130,  'diam': 1.200, 'nom': '12mm'},
    '1/2"':   {'area': 1.290,  'diam': 1.270, 'nom': '1/2"'},
    '5/8"':   {'area': 1.990,  'diam': 1.588, 'nom': '5/8"'},
    '3/4"':   {'area': 2.840,  'diam': 1.905, 'nom': '3/4"'},
    '1"':     {'area': 5.100,  'diam': 2.540, 'nom': '1"'},
    '1 3/8"': {'area': 10.060, 'diam': 3.581, 'nom': '1 3/8"'},
    '6mm':    {'area': 0.280,  'diam': 0.600, 'nom': '6mm'},
    '8mm':    {'area': 0.500,  'diam': 0.800, 'nom': '8mm'},
    '-':      {'area': 0.000,  'diam': 0.000, 'nom': '-'}
}

# Parámetros y Factores Normativos
PHI_FLEXION = 0.90
PHI_CORTE = 0.85
PHI_TORSION = 0.85
ES_MODULO = 2000000.0  # kg/cm²
EPSILON_CU = 0.003
EPSILON_TY = 0.0021    # fy / Es para fy = 4200

# Parámetros constructivos y de detallado (vigas continuas)
REDONDEO_CONSTRUCTIVO = 0.05      # m, múltiplo de redondeo de longitudes de corte
LONGITUD_COMERCIAL_BARRA = 9.00   # m, longitud comercial de varilla en el Perú
ESPACIAMIENTO_LIBRE_MIN = 2.50    # cm, separación libre mínima entre barras (E.060 7.6.1)
SEPARACION_CAPAS = 2.50           # cm, separación libre entre capas (E.060 7.6.2)
REC_LIBRE_DEFAULT = 4.00          # cm, recubrimiento libre al estribo
REC_ANCLAJE_APOYO = 0.05          # m, recubrimiento del extremo de barra dentro del apoyo
DX_GANCHO_CONCENTRICO = 0.022     # m, separación entre ganchos concéntricos de un apoyo extremo
# m, separación visible entre ganchos anidados de un apoyo (se lee en el plano, como en los de Luis): se usa si ningún
# gancho pierde su ldh; si no, la de DX_GANCHO_CONCENTRICO
PASO_GANCHOS = 0.05
HOLGURA_PATAS = 0.02              # m, separación mínima entre las puntas de las patas superior e inferior
FACTOR_EMPALME_CLASE_B = 1.30     # E.060 12.15.1: empalme por traslapo clase B = 1.3 Ld

# Pata del gancho típico de viga chata (m): cabe en el peralte de losa (detalle típico de Luis, 15 cm)
PATA_GANCHO_CHATA: float = 0.15

# Anclaje corto de un bastón en un apoyo extremo ancho (placa): solo si Ld (o ldh) cabe con este margen antes del fondo;
# si no, la barra llega al fondo con su gancho como siempre (m)
HOLGURA_ANCLAJE_CORTO: float = 0.10
