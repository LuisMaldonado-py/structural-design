# -*- coding: utf-8 -*-
"""Módulo de Diseño por Torsión según Norma E.060 (Capítulo 11.6)."""

import math
from typing import List, Optional, Sequence, Tuple

import numpy as np
from .constantes import PHI_TORSION, TABLA_ACEROS
from .materiales import Materiales
from .seccion import GeometriaSeccion

class DisenoTorsion:
    """Implementa el diseño completo por torsión: umbrales, compresión diagonal, estribos y piel."""

    def __init__(self, materiales: Materiales, seccion: GeometriaSeccion,
                 reducir_compatibilidad: bool = False,
                 descontar_excedente_flexion: bool = True):
        self.mat = materiales
        self.sec = seccion
        self.reducir_compatibilidad = reducir_compatibilidad
        self.descontar_excedente_flexion = descontar_excedente_flexion
        self.phi_t = PHI_TORSION

    def s_minimo_estribos(self, nom_est: str) -> float:
        """s (cm) del área mínima de estribos cerrados (E.060 11.6.5.2): 2·Ab·fy/(máx(0.2√f'c, 3.5)·bw)."""
        return 2.0 * TABLA_ACEROS[nom_est]['area'] * self.mat.fy / (max(0.2 * math.sqrt(self.mat.fc), 3.5) * self.sec.b)

    def evaluar_torsion(self, Tu_izq: float, Tu_der: float,
                        x_local_T, Tmax, Tmin, L_n: float,
                        Vu_corte_dis: float, Vs_req: float, Vc: float, d_corte: float,
                        nom_est: str, n_ramas: int, Lo_cm: float,
                        So_adop: float, Snc_adop: float, n_est_conf: int,
                        secciones_flexion: Optional[Sequence[Sequence[Tuple[float, float]]]] = None,
                        piel_barras: list = None, Vu_no_conf: float = None) -> dict:
        """
        Evalúa completamente los requerimientos de torsión. Cada zona con el máximo de su subtramo (E.060 11.6.2.4 y
        11.1.3: el valor constante solo vale hasta d de la cara): el confinamiento con el Tu de las caras y el corte de
        diseño; fuera de él, con el mayor Tu entre Lo y Ln − Lo y el Vu donde termina el confinamiento (``Vu_no_conf``).

        ``secciones_flexion``: por sección (cara izquierda, centro, cara derecha), sus pares (As colocado, As requerido)
        arriba y abajo. El excedente de flexión cubre parte de Al solo en su propia sección (E.060 11.6.3.8) y la piel
        va corrida en todo el tramo: se descuenta el de la sección que menos tiene.
        """
        Acp = self.sec.b * self.sec.h
        Pcp = 2.0 * (self.sec.b + self.sec.h)
        dest_cm = TABLA_ACEROS.get(nom_est, TABLA_ACEROS['3/8"'])['diam']
        c_eje_estribo = self.sec.rec_libre + dest_cm / 2.0
        b_oh = max(0.0, self.sec.b - 2.0 * c_eje_estribo)
        h_oh = max(0.0, self.sec.h - 2.0 * c_eje_estribo)
        Aoh = b_oh * h_oh
        Ph = 2.0 * (b_oh + h_oh)
        Ao = 0.85 * Aoh

        phi_Tn_umbral = (self.phi_t * 0.27 * math.sqrt(self.mat.fc) * (Acp ** 2) / Pcp) / 1.0e5
        phi_Tcr = (self.phi_t * 1.1 * math.sqrt(self.mat.fc) * (Acp ** 2) / Pcp) / 1.0e5

        Tu_confinada = max(abs(Tu_izq), abs(Tu_der))
        if x_local_T is not None and len(x_local_T) > 0 and Tmax is not None:
            lo_m = min(max(Lo_cm, 0.0) / 100.0, 0.5 * L_n)
            mask_centro = (x_local_T >= lo_m - 1.0e-9) & (x_local_T <= L_n - lo_m + 1.0e-9)
            if np.any(mask_centro):
                Tu_no_conf = float(max(np.abs(Tmax[mask_centro]).max(), np.abs(Tmin[mask_centro]).max()))
            else:
                Tu_no_conf = min(abs(Tu_izq), abs(Tu_der))
        else:
            Tu_no_conf = min(abs(Tu_izq), abs(Tu_der))

        if self.reducir_compatibilidad:
            Tu_dis_confinada = min(Tu_confinada, phi_Tcr)
            Tu_dis_no_conf = min(Tu_no_conf, phi_Tcr)
            modo_torsion = "COMPATIBILIDAD (reducido a phi*Tcr)"
        else:
            Tu_dis_confinada = Tu_confinada
            Tu_dis_no_conf = Tu_no_conf
            modo_torsion = "EQUILIBRIO (torsor completo)"

        requiere_diseno = (max(Tu_dis_confinada, Tu_dis_no_conf) > phi_Tn_umbral)

        phi_vn_max = self.phi_t * (0.53 * math.sqrt(self.mat.fc) + 2.10 * math.sqrt(self.mat.fc))
        vu_comb = 0.0
        dc_torsion_strut = 0.0
        At_s_conf, At_s_no_conf = 0.0, 0.0
        Av_s_conf, Av_s_no_conf = 0.0, 0.0
        Al_calc, Al_min, Al_dis, Al_neto = 0.0, 0.0, 0.0, 0.0
        excedentes: List[float] = []
        As_piel_cara_req, As_piel_col = 0.0, 0.0
        txt_piel = "No requerida"
        So_t = So_adop
        Snc_t = Snc_adop
        n_est_conf_t = n_est_conf
        texto_estribos_final = f"{n_ramas} ramas {nom_est}: 1@0.05, {n_est_conf}@{So_adop/100:.3g}, Rto@{Snc_adop/100:.2g}"

        if requiere_diseno:
            vu_comb = math.sqrt(((Vu_corte_dis * 1000.0) / (self.sec.b * d_corte)) ** 2 +
                                ((Tu_dis_confinada * 1.0e5 * Ph) / (1.7 * (Aoh ** 2))) ** 2)
            dc_torsion_strut = vu_comb / phi_vn_max

            At_s_conf = (Tu_dis_confinada * 1.0e5) / (2.0 * self.phi_t * Ao * self.mat.fy)
            At_s_no_conf = (Tu_dis_no_conf * 1.0e5) / (2.0 * self.phi_t * Ao * self.mat.fy)

            Av_s_conf = (Vs_req * 1000.0) / (self.mat.fy * d_corte)
            Vu_nc = Vu_corte_dis if Vu_no_conf is None else Vu_no_conf
            Av_s_no_conf = max(0.0, (Vu_nc / self.phi_t - Vc) * 1000.0) / (self.mat.fy * d_corte)

            Atot_s_conf = (2.0 / n_ramas) * Av_s_conf + 2.0 * At_s_conf
            Atot_s_no_conf = (2.0 / n_ramas) * Av_s_no_conf + 2.0 * At_s_no_conf

            A_estribo_cerrado = 2.0 * TABLA_ACEROS[nom_est]['area']
            s_tc_calc = A_estribo_cerrado / Atot_s_conf if Atot_s_conf > 0 else 30.0
            s_tnc_calc = A_estribo_cerrado / Atot_s_no_conf if Atot_s_no_conf > 0 else 30.0

            # 11.6.5.2: Av + 2At ≥ máx(0.2√f'c, 3.5)·bw·s/fyt con el estribo cerrado, aunque Vu ≤ ϕVc/2
            lim_st_torsion = min(Ph / 8.0, 30.0, self.s_minimo_estribos(nom_est))
            So_t = max(2.5, math.floor(min(So_adop, s_tc_calc, lim_st_torsion) / 2.5) * 2.5)
            Snc_t = max(2.5, math.floor(min(Snc_adop, s_tnc_calc, lim_st_torsion) / 2.5) * 2.5)

            if Lo_cm > 0:
                n_est_conf_t = math.ceil((Lo_cm - 5.0) / So_t)
                texto_estribos_final = f"{n_ramas} ramas {nom_est}: 1@0.05, {n_est_conf_t}@{So_t/100:.3g}, Rto@{Snc_t/100:.2g}"
            else:
                n_est_conf_t = 0
                texto_estribos_final = f"{n_ramas} ramas {nom_est}: 1@0.05, Rto@{Snc_t/100:.2g}"

            Al_calc = At_s_conf * Ph
            At_s_min = 1.76 * self.sec.b / self.mat.fy
            Al_min = max(0.0, (1.33 * math.sqrt(self.mat.fc) * Acp / self.mat.fy) - max(At_s_conf, At_s_min) * Ph)
            Al_dis = max(Al_calc, Al_min)

            if self.descontar_excedente_flexion:
                excedentes = [sum(max(0.0, col - req) for col, req in caras) for caras in secciones_flexion or ()]
            Al_neto = max(0.0, Al_dis - min(excedentes, default=0.0))

            # E.060 11.6.6.2: el Al neto va en las caras laterales en toda viga, cualquiera sea su peralte
            As_piel_cara_req = (Al_neto / 2.0)
            if piel_barras:
                As_piel_col = sum(c * TABLA_ACEROS[d]['area'] for c, d in piel_barras)
                txt_piel = " + ".join([f"{c}Ø{d}" for c, d in piel_barras])
            else:
                As_piel_col = 0.0
                txt_piel = f"Requerido: {As_piel_cara_req:.2f} cm²/cara"

        return {
            'Acp': Acp, 'Pcp': Pcp, 'Aoh': Aoh, 'Ph': Ph, 'Ao': Ao,
            'phi_Tn_umbral': phi_Tn_umbral, 'phi_Tcr': phi_Tcr,
            'Tu_confinada': Tu_confinada, 'Tu_no_conf': Tu_no_conf,
            'Tu_dis_confinada': Tu_dis_confinada, 'Tu_dis_no_conf': Tu_dis_no_conf,
            'modo_torsion': modo_torsion, 'requiere_diseno': requiere_diseno,
            'vu_comb': vu_comb, 'phi_vn_max': phi_vn_max, 'dc_strut': dc_torsion_strut,
            'At_s_conf': At_s_conf, 'At_s_no_conf': At_s_no_conf,
            'Al_dis': Al_dis, 'Al_neto': Al_neto, 'excedentes_flexion': excedentes,
            'As_piel_cara_req': As_piel_cara_req, 'As_piel_col': As_piel_col, 'txt_piel': txt_piel,
            'So_t': So_t, 'Snc_t': Snc_t, 'n_est_conf_t': n_est_conf_t,
            'texto_estribos_final': texto_estribos_final
        }
