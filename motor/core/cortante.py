# -*- coding: utf-8 -*-
"""Módulo de Diseño a Cortante y Capacidad Sismorresistente (Norma E.060 Capítulos 11 y 21)."""

import math
from typing import Any, Dict, List, Optional, Tuple

from .constantes import PHI_CORTE, PHI_FLEXION, TABLA_ACEROS
from .materiales import Materiales
from .seccion import GeometriaSeccion

class DisenoCortante:
    """Implementa el diseño a fuerza cortante por análisis y por capacidad sísmica."""

    def __init__(self, materiales: Materiales, seccion: GeometriaSeccion,
                 L_n: float, sistema_estructural: str = "porticos",
                 factor_servicio_vg: float = 1.25, formula_vc: str = "simplificada",
                 norma_e060: str = "2009", criterios_aci: bool = False, vc_cero_confinamiento: bool = False,
                 L_capacidad: Optional[float] = None):
        self.mat = materiales
        self.sec = seccion
        self.L_n = float(L_n)
        # Luz con la que se reparten los momentos en el cortante por capacidad: la del modelo o la libre (config)
        self.L_cap = float(L_capacidad) if L_capacidad else self.L_n
        self.sistema = sistema_estructural.lower().strip()
        self.factor_vg = float(factor_servicio_vg)
        self.formula_vc = formula_vc.lower().strip()
        self.phi_v = PHI_CORTE
        self.norma_e060 = norma_e060
        self.criterios_aci = criterios_aci
        self.vc_cero_confinamiento = vc_cero_confinamiento

    def resistencia_concreto_simplificada(self, d_corte: float) -> float:
        """Vc = 0.53·√f'c·bw·d en tonf (E.060 Art. 11.3.1.1)."""
        return (0.53 * math.sqrt(self.mat.fc) * self.sec.b * d_corte) / 1000.0

    def resistencia_concreto_detallada(self, d_corte: float, Vu: float, Mu: float, As_traccion: float) -> float:
        """
        Vc = (0.5·√f'c + 176·ρw·Vu·d/Mu)·bw·d <= 0.93·√f'c·bw·d en tonf (E.060 Art. 11.3.2.1),
        con Vu·d/Mu <= 1. Vu en tonf, Mu en tonf-m, d en cm, As en cm².
        """
        rho_w = As_traccion / (self.sec.b * d_corte) if d_corte > 0 else 0.0
        Mu_abs = abs(Mu)
        relacion = 1.0 if Mu_abs < 1.0e-6 else min(1.0, abs(Vu) * (d_corte / 100.0) / Mu_abs)
        vc = (0.5 * math.sqrt(self.mat.fc) + 176.0 * rho_w * relacion) * self.sec.b * d_corte / 1000.0
        vc_max = 0.93 * math.sqrt(self.mat.fc) * self.sec.b * d_corte / 1000.0
        return min(vc, vc_max)

    def resistencia_concreto(self, d_corte: float, Vu: Optional[float] = None, Mu: Optional[float] = None,
                             As_traccion: Optional[float] = None) -> float:
        """
        Resistencia nominal del concreto al corte Vc en tonf. Usa la fórmula detallada cuando
        ``formula_vc == 'detallada'`` y se proporcionan Vu, Mu y As de tracción; si no, la simplificada.
        """
        if self.formula_vc == "detallada" and Vu is not None and Mu is not None and As_traccion is not None:
            return self.resistencia_concreto_detallada(d_corte, Vu, Mu, As_traccion)
        return self.resistencia_concreto_simplificada(d_corte)

    def momento_probable(self, As: float, d: float) -> float:
        """Mpr (tonf-m) con fs = 1.25·fy y ϕ = 1, recalculando el bloque de compresión (E.060 21.5.4)."""
        fs = 1.25 * self.mat.fy
        a = As * fs / (0.85 * self.mat.fc * self.sec.b)
        return As * fs * (d - a / 2.0) / 1.0e5

    def calcular_cortante_capacidad(self, phiMn_sup_izq: float, phiMn_der_pos: float,
                                    phiMn_izq_pos: float, phiMn_sup_der: float,
                                    Vs_izq: float, Vs_der: float,
                                    Vu_izq_etabs: float, Vu_der_etabs: float,
                                    Mu_critico: Optional[float] = None,
                                    As_traccion: Optional[float] = None,
                                    momentos_probables: Optional[Tuple[float, float, float, float]] = None,
                                    V25_izq: Optional[float] = None, V25_der: Optional[float] = None) -> dict:
        """
        Calcula el cortante de diseño Vu según capacidad sismorresistente (E.060 Art. 21.4.3 / 21.5.4.1).
        - Muros y dual I: Vu = máx(Vu análisis, mín(Ve con Mn, V con sismo × 2.5)).
        - Pórticos y dual II: Vu = máx(Vu análisis, Ve con Mpr).
        ``momentos_probables`` = (Mpr- izq, Mpr+ der, Mpr+ izq, Mpr- der) en pórticos; sin ellos se usa 1.25·Mn.
        ``Mu_critico`` y ``As_traccion`` habilitan Vc detallado (sección crítica de la cara gobernante).
        """
        f_prob = 1.25 if self.sistema in ("porticos", "dual2", "especial") else (1.0 if self.sistema in ("muros", "dual1") else 0.0)

        Vg_izq = self.factor_vg * Vs_izq
        Vg_der = self.factor_vg * Vs_der

        Mn_cap_izq_neg = (phiMn_sup_izq / PHI_FLEXION) * (f_prob if f_prob > 0 else 1.0)
        Mn_cap_der_neg = (phiMn_sup_der / PHI_FLEXION) * (f_prob if f_prob > 0 else 1.0)
        Mn_cap_izq_pos = (phiMn_izq_pos / PHI_FLEXION) * (f_prob if f_prob > 0 else 1.0)
        Mn_cap_der_pos = (phiMn_der_pos / PHI_FLEXION) * (f_prob if f_prob > 0 else 1.0)
        if momentos_probables is not None and self.sistema == "porticos":
            Mn_cap_izq_neg, Mn_cap_der_pos, Mn_cap_izq_pos, Mn_cap_der_neg = momentos_probables

        V1_cap = (Mn_cap_izq_neg + Mn_cap_der_pos) / self.L_cap
        V2_cap = (Mn_cap_izq_pos + Mn_cap_der_neg) / self.L_cap

        Vei_1 = Vg_izq + V1_cap
        Ved_1 = Vg_der - V1_cap
        Vei_2 = Vg_izq - V2_cap
        Ved_2 = Vg_der + V2_cap

        # En magnitud en ambas caras: con el sismo en un sentido el cortante de la cara puede cambiar de signo
        Vei = max(abs(Vei_1), abs(Vei_2))
        Ved = max(abs(Ved_1), abs(Ved_2))

        if self.sistema == "muros":
            Vu_dis_izq = max(Vu_izq_etabs, min(Vei, Vei if V25_izq is None else V25_izq))
            Vu_dis_der = max(Vu_der_etabs, min(Ved, Ved if V25_der is None else V25_der))
        elif self.sistema == "porticos":
            Vu_dis_izq = max(Vei, Vu_izq_etabs)
            Vu_dis_der = max(Ved, Vu_der_etabs)
        else:
            Vu_dis_izq = Vu_izq_etabs
            Vu_dis_der = Vu_der_etabs

        Vu_corte_dis = max(Vu_dis_izq, Vu_dis_der)

        d_corte = min(self.sec.d_sup, self.sec.d_inf)
        Vc = self.resistencia_concreto(d_corte, Vu_corte_dis if Mu_critico is not None else None,
                                       Mu_critico, As_traccion)
        # ACI 318 18.6.5.2 (opcional, aparte de los criterios ACI): Vc = 0 en la zona de confinamiento de pórticos
        # si el cortante sísmico es ≥ 50 % de Vu
        vc_cero = (self.vc_cero_confinamiento and self.sistema == "porticos" and Vu_corte_dis > 0.0
                   and max(V1_cap, V2_cap) >= 0.5 * Vu_corte_dis)
        Vs_req = max(0.0, (Vu_corte_dis / self.phi_v) - (0.0 if vc_cero else Vc))
        Vs_max_norma = (2.1 * math.sqrt(self.mat.fc) * self.sec.b * d_corte) / 1000.0

        return {
            'Vc': Vc,
            'Vc_conf': 0.0 if vc_cero else Vc,
            'phi_Vc': self.phi_v * Vc,
            'f_prob': f_prob,
            'V1_cap': V1_cap,
            'V2_cap': V2_cap,
            'Vei': Vei,
            'Ved': Ved,
            'Vu_dis_izq': Vu_dis_izq,
            'Vu_dis_der': Vu_dis_der,
            'Vu_max': Vu_corte_dis,
            'Vs_req': Vs_req,
            'Vs_max': Vs_max_norma,
            'd_corte': d_corte
        }

    def separacion_por_corte(self, Vu: float, Vc: float, nom_est: str, n_ramas: int, db_long: float, d_corte: float) -> float:
        """
        Separación máxima (cm) que pide un cortante Vu fuera del confinamiento (E.060 11.5):
        Vu ≤ ϕVc/2: mín(16 db, 48 de, b) con ACI 318, si no mín(d/2, 60); ϕVc/2 < Vu ≤ ϕVc: además Av mín;
        ϕVc < Vu: Av·fy·d/Vs, con mín(d/2, 60) si Vs ≤ 1.1√f'c·b·d y mín(d/4, 30) si lo supera.
        """
        Av = n_ramas * TABLA_ACEROS[nom_est]['area']
        de = TABLA_ACEROS[nom_est]['diam']
        Vs = max(0.0, Vu / self.phi_v - Vc)
        s = min(d_corte / 2.0, 60.0) if Vs <= 1.1 * math.sqrt(self.mat.fc) * self.sec.b * d_corte / 1000.0 else min(d_corte / 4.0, 30.0)
        if Vs > 0.01:
            s = min(s, Av * self.mat.fy * d_corte / (Vs * 1000.0))
        if Vu > 0.5 * self.phi_v * Vc:
            return min(s, Av * self.mat.fy / (max(0.2 * math.sqrt(self.mat.fc), 3.5) * self.sec.b))
        return min(16.0 * db_long, 48.0 * de, self.sec.b) if self.criterios_aci else s

    def espaciamientos_normativos(self, nom_est: str, n_ramas: int, Vs_req: float,
                                  db_min_long: float, d_corte: float, Vu_cara: Optional[float] = None,
                                  Vu_resto: Optional[float] = None, Vc: Optional[float] = None,
                                  s_max_extra: Optional[float] = None) -> dict:
        """
        Determina los espaciamientos de estribos confinados So y del resto Snc: el menor entre lo que pide la fuerza
        cortante y lo que piden las disposiciones de la norma.
        ``Vu_cara`` y ``Vu_resto`` son el cortante de diseño en la cara y en el centro: con ellos el resto resiste su
        cortante y se aplica Av mín cuando Vu > ϕVc/2 (E.060 11.5.6). ``s_max_extra`` (cm): tope adicional para So y
        Snc, p. ej. 16 db, 48 de, b con acero en compresión (E.060 7.11.1).
        """
        Av_est = n_ramas * TABLA_ACEROS.get(nom_est, TABLA_ACEROS['3/8"'])['area']
        dest_cm = TABLA_ACEROS.get(nom_est, TABLA_ACEROS['3/8"'])['diam']

        Lo_cm = 2.0 * self.sec.h if self.sistema != "no_sismica" else 0.0

        n2019 = self.norma_e060 == "2019"
        if self.sistema == "muros":
            # E.060 2009 21.4.4.4: d/4 (no es necesario menor de 15 cm), 10 db, 24 de, 30 cm; 2019: d/4, 8 db, 24 de, 30 cm
            lim_d4 = d_corte / 4.0 if n2019 else max(d_corte / 4.0, 15.0)
            So_limite = min(lim_d4, (8.0 if n2019 else 10.0) * db_min_long, 24.0 * dest_cm, 30.0)
        elif self.sistema == "porticos":
            # E.060 2009 21.5.3.2: d/4, 8 db, 24 de, 30 cm; 2019: d/4, 6 db, 15 cm
            if n2019:
                So_limite = min(d_corte / 4.0, 6.0 * db_min_long, 15.0)
            else:
                So_limite = min(d_corte / 4.0, 8.0 * db_min_long, 24.0 * dest_cm, 30.0)
        else:
            So_limite = min(d_corte / 2.0, 30.0)

        if Vs_req > 0.01:
            So_calc = (Av_est * self.mat.fy * d_corte) / (Vs_req * 1000.0)
        else:
            So_calc = So_limite

        # Av mínimo (E.060 11.5.6.3): s ≤ Av·fy / (máx(0.2·√f'c, 3.5)·b), si Vu > ϕVc/2
        Vc_ref = self.resistencia_concreto_simplificada(d_corte) if Vc is None else Vc
        s_av_min = Av_est * self.mat.fy / (max(0.2 * math.sqrt(self.mat.fc), 3.5) * self.sec.b)
        exige_min = lambda Vu: Vu is not None and Vu > 0.5 * self.phi_v * Vc_ref

        So_ref = min(So_limite, So_calc, s_av_min) if exige_min(Vu_cara) else min(So_limite, So_calc)
        So_adop = max(5.0, math.floor(So_ref / 2.5) * 2.5)

        Vs_resto = Vs_req if Vu_resto is None else max(0.0, Vu_resto / self.phi_v - Vc_ref)
        V_aci_lim = (1.1 * math.sqrt(self.mat.fc) * self.sec.b * d_corte) / 1000.0
        if Vs_resto <= V_aci_lim:
            Snc_max = min(d_corte / 2.0, 60.0)
        else:
            Snc_max = min(d_corte / 4.0, 30.0)
        if Vu_resto is not None:
            # Por fuerza (Av·fy·d/Vs) y por norma (d/2 o d/4, Av mín, ACI): manda la menor separación
            Snc_max = min(Snc_max, self.separacion_por_corte(Vu_resto, Vc_ref, nom_est, n_ramas, db_min_long, d_corte))
        if exige_min(Vu_cara):
            # Av mín (11.5.6.3) en todo el tramo si en alguna parte Vu > ϕVc/2, igual que la verificación
            Snc_max = min(Snc_max, s_av_min)
        if s_max_extra is not None:
            So_adop = max(5.0, math.floor(min(So_adop, s_max_extra) / 2.5) * 2.5)
            Snc_max = min(Snc_max, s_max_extra)
        Snc_adop = max(5.0, math.floor(Snc_max / 2.5 + 1.0e-9) * 2.5)

        n_conf = int(math.ceil((Lo_cm - 5.0) / So_adop)) if Lo_cm > 0 else 0

        return {
            'Av_est': Av_est,
            'dest_cm': dest_cm,
            'Lo_cm': Lo_cm,
            'So_limite': So_limite,
            'So_calc': So_calc,
            'So_adop': So_adop,
            'Snc_adop': Snc_adop,
            'cant_conf': n_conf,
            's1': 0.05,
            's_conf_m': So_adop / 100.0,
            's_resto_m': Snc_adop / 100.0,
            'texto_distribucion': f"1@0.05, {n_conf}@{So_adop/100:.2f}, Rto@{Snc_adop/100:.2f} c/ext" if n_conf > 0 else f"1@0.05, Rto@{Snc_adop/100:.2f}"
        }

    @staticmethod
    def db_estribo_minimo(sistema: str, db_long_max: float) -> float:
        """Diámetro mínimo del estribo (cm) según la barra longitudinal mayor (E.060 21.4.4.4 y 21.5.3.2)."""
        if db_long_max > 2.54 + 1.0e-6:
            return 1.27
        if sistema == "porticos" or db_long_max > 1.588 + 1.0e-6:
            return 0.95
        return 0.8

    @staticmethod
    def estribaje_gravedad(So_cm: float, n_conf: int) -> Tuple[float, int, float]:
        """Estribaje de una viga de gravedad a partir del sísmico del cap. 21 (criterio del proyecto): a la separación
        de confinamiento se le suman 2.5 cm, el grupo lleva 3 estribos menos y el resto va al doble de esa separación.
        1@.05, 9@.10, rto@.20 → 1@.05, 6@.125, rto@.25. Devuelve (separación del grupo, estribos del grupo, resto), en cm."""
        s = So_cm + 2.5
        return s, max(0, int(n_conf) - 3), 2.0 * s

    def estribos_gravedad(self, nom_est: str, n_ramas: int, db_long: float, d_corte: float, L_n: float, Vu_cara: float,
                          vu_fuera: Any) -> Tuple[int, float, float]:
        """Estribos de una viga de gravedad en un edificio sísmico: los del cap. 21 de este sistema (``self.sistema``)
        pasados por ``estribaje_gravedad`` y, donde el cortante lo pide (Vu > ϕVc; con h > 25 cm, Vu > ϕVc/2, E.060
        11.5.6.1), cerrados a la separación de 11.5. ``Vu_cara``: cortante de diseño junto al apoyo; ``vu_fuera(x)``:
        el mayor a x m de las caras. Devuelve (estribos del grupo, su separación, resto) en cm; un grupo de 0: una
        sola separación."""
        base = self.espaciamientos_normativos(nom_est, n_ramas, 0.0, db_long, d_corte)
        s_grupo, n, s_resto = self.estribaje_gravedad(base["So_adop"], base["cant_conf"])
        vc = self.resistencia_concreto_simplificada(d_corte)
        umbral = self.phi_v * vc * (1.0 if self.sec.h <= 25.0 + 1.0e-9 else 0.5)

        def pide(v: float) -> Optional[float]:
            if v <= umbral + 1.0e-9:
                return None
            return max(2.5, math.floor(self.separacion_por_corte(v, vc, nom_est, n_ramas, db_long, d_corte) / 2.5 + 1.0e-9) * 2.5)

        if n > 0:
            req = pide(Vu_cara)
            if req is not None and req < s_grupo:
                n, s_grupo = int(math.ceil(n * s_grupo / req - 1.0e-9)), req          # el grupo cubre el mismo largo
            x_e = 0.05 + n * s_grupo / 100.0
            req = pide(vu_fuera(x_e)) if 2.0 * x_e < L_n else None
            if req is not None:
                s_resto = min(s_resto, req)
            if s_resto <= s_grupo + 1.0e-9 or 2.0 * x_e >= L_n:
                n, s_resto = 0, min(s_resto, s_grupo)
        if n == 0:
            req = pide(Vu_cara)
            if req is not None:
                s_resto = min(s_resto, req)
        return n, (s_grupo if n else 0.0), s_resto

    # Extensiones para vigas continuas
    @staticmethod
    def es_viga_chata(h_cm: float, h_max_chata: float = 25.0) -> bool:
        """Viga chata: peralte h <= h_max (no se cuenta el aporte de estribos a Vs)."""
        return h_cm <= h_max_chata + 1.0e-9

    def verificar_viga_chata(self, Vu: float, d_corte: float, s_montaje_m: float = 0.25) -> Dict[str, Any]:
        """Viga chata: se exige ϕVc >= Vu y se colocan estribos de montaje 1@0.05, Rto@s_montaje."""
        Vc = self.resistencia_concreto_simplificada(d_corte)
        return {
            "Vc": Vc, "phi_Vc": self.phi_v * Vc, "Vu": Vu, "cumple": self.phi_v * Vc >= Vu - 1.0e-9,
            "s_resto_m": s_montaje_m, "texto_distribucion": f"1@0.05, Rto@{s_montaje_m:.2f} (montaje)",
        }

    @staticmethod
    def posiciones_estribos(L_n: float, s1: float, s_conf: float, n_conf: int, s_resto: float,
                            s_trans: float = 0.0, n_trans: int = 0) -> List[float]:
        """
        Abscisas locales (m) de cada estribo en un tramo de luz libre L_n, distribución simétrica:
        1@s1, n_conf@s_conf, n_trans@s_trans desde cada cara y el resto a s_resto centrado en el vano.
        """
        izq: List[float] = [s1]
        for _ in range(max(0, n_conf)):
            izq.append(izq[-1] + s_conf)
        for _ in range(max(0, n_trans)):
            izq.append(izq[-1] + s_trans)
        izq = [x for x in izq if x <= L_n / 2.0 + 1.0e-9]
        izq = DisenoCortante.suavizar_centro(izq, L_n, s_resto)
        der = [L_n - x for x in izq]
        x_a, x_b = izq[-1], der[-1]
        hueco = x_b - x_a
        centro: List[float] = []
        if hueco > s_resto + 1.0e-9:
            n_esp = int(math.ceil(hueco / s_resto - 1.0e-9))
            paso = hueco / n_esp
            centro = [x_a + paso * k for k in range(1, n_esp)]
        todas = sorted(set(round(x, 4) for x in izq + centro + der))
        return [x for x in todas if 0.0 < x < L_n]

    @staticmethod
    def suavizar_centro(izq: List[float], L_n: float, s_resto: float) -> List[float]:
        """
        Mitad izquierda de los estribos (la derecha es su espejo) sin un hueco central más chico que el espacio vecino:
        cuando las zonas de las dos caras se encuentran al centro, el último estribo de cada lado dejaba un hueco corto
        (hasta 3 cm) y ϕVn saltaba hacia arriba al centro. Si el espacio que queda con un solo estribo al centro no pasa
        el del resto (s_resto), los dos centrales se vuelven uno; si no, los últimos espacios se reparten iguales.
        """
        if len(izq) < 2:
            return izq
        hueco = L_n - 2.0 * izq[-1]
        s_prev = izq[-1] - izq[-2]
        if hueco > s_resto + 1.0e-9 or hueco >= s_prev - 1.0e-6:
            return izq
        if s_prev + hueco / 2.0 <= s_resto + 1.0e-9:
            return izq[:-1] + [L_n / 2.0]          # el par central se vuelve uno, al centro (el espejo lo repite)
        # Repartir iguales los m espacios previos de cada lado y el central, hasta no bajar del 90 % del espacio
        m = min(len(izq) - 1, max(1, int(math.ceil((0.9 * s_prev - hueco) / (0.2 * s_prev) - 1.0e-9))))
        x0 = izq[-m - 1]
        paso = (L_n - 2.0 * x0) / (2 * m + 1)
        return izq[:-m] + [x0 + paso * k for k in range(1, m + 1)]
