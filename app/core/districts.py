"""The parts of Abuja a driver can say they usually drive in (Q30, D229).

One list: the ids go to the website and the app through the API schema, and matching
uses the centres. Ids are stored on driver profiles and frozen in job offers, so an id
never changes meaning.

Centres © OpenStreetMap contributors, available under the Open Database Licence
(https://www.openstreetmap.org/copyright). Where it maps no centre, the point is a
mapped place inside the district: Apo, Ivory Crown Estate (way 1049219329); Central
Area, the National Mosque (relation 12186054); Galadimawa, Royal Health Care (node
10750704915); Gwagwalada, Peace Mass Transit (node 14024364147); Life Camp, Life Camp
Junction (node 889068210); Lokogoma, Basic Estate (way 662282646); Lugbe, Lugbe Bus
Stop (node 14024356419); Nyanya, the Abuja-Keffi Expressway (way 694346041).
"""

from collections.abc import Iterable
from enum import StrEnum
from typing import Annotated

from pydantic import AfterValidator, Field


class District(StrEnum):
    label: str
    longitude: float
    latitude: float

    def __new__(cls, value: str, label: str, longitude: float, latitude: float) -> "District":
        member = str.__new__(cls, value)
        member._value_ = value
        member.label = label
        member.longitude = longitude
        member.latitude = latitude
        return member

    APO = "apo", "Apo", 7.4942613, 8.9886596
    ASOKORO = "asokoro", "Asokoro", 7.5196863, 9.0423462
    CENTRAL_AREA = "central_area", "Central Area", 7.4896417, 9.0601952
    DAKIBIYU = "dakibiyu", "Dakibiyu", 7.4206411, 9.0411976
    DURUMI = "durumi", "Durumi", 7.4643335, 9.0194624
    DUTSE_ALHAJI = "dutse_alhaji", "Dutse Alhaji", 7.3726609, 9.1399589
    GALADIMAWA = "galadimawa", "Galadimawa", 7.4272489, 8.9923713
    GARKI = "garki", "Garki", 7.4818316, 9.0352005
    GARKI_II = "garki_ii", "Garki II", 7.4985821, 9.0321656
    GUDU = "gudu", "Gudu", 7.4799035, 9.0081772
    GUZAPE = "guzape", "Guzape", 7.507273, 9.0112476
    GWAGWALADA = "gwagwalada", "Gwagwalada", 7.0917698, 8.9347151
    GWARINPA = "gwarinpa", "Gwarinpa", 7.3929654, 9.109821
    JABI = "jabi", "Jabi", 7.4210076, 9.0646229
    JAHI = "jahi", "Jahi", 7.4387542, 9.1096209
    KADO = "kado", "Kado", 7.4274406, 9.0906699
    KATAMPE = "katampe", "Katampe", 7.4617179, 9.1028513
    KAURA = "kaura", "Kaura", 7.4456131, 9.003157
    KUBWA = "kubwa", "Kubwa", 7.3410781, 9.1526752
    KUJE = "kuje", "Kuje", 7.2272022, 8.8796312
    KUKWABA = "kukwaba", "Kukwaba", 7.4496812, 9.0339259
    LIFE_CAMP = "life_camp", "Life Camp", 7.4041828, 9.0675379
    LOKOGOMA = "lokogoma", "Lokogoma", 7.4732799, 8.9664033
    LUGBE = "lugbe", "Lugbe", 7.3799952, 8.9808369
    MABUSHI = "mabushi", "Mabushi", 7.4493904, 9.0837669
    MAITAMA = "maitama", "Maitama", 7.4908053, 9.0900989
    NYANYA = "nyanya", "Nyanya", 7.5807293, 9.0281336
    UTAKO = "utako", "Utako", 7.4435303, 9.06911
    WUSE = "wuse", "Wuse", 7.4665551, 9.0620454
    WUSE_II = "wuse_ii", "Wuse II", 7.4759718, 9.0761981
    WUYE = "wuye", "Wuye", 7.4425337, 9.0497696


def _sorted_unique(values: Iterable[District]) -> list[District]:
    return sorted(set(values))


# A driver's areas in a request: at least one, each once, always stored in one order.
UsualAreas = Annotated[list[District], Field(min_length=1), AfterValidator(_sorted_unique)]
