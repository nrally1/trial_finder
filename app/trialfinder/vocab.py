"""Small, hand-curated vocabularies used by the rule-based parser and matcher.

These are deliberately simple and readable. The LLM parser exists for the
long tail of phrasings that a word list will never cover.
"""
from __future__ import annotations

# canonical condition -> phrases a patient (or a trial record) might use
CONDITIONS: dict[str, list[str]] = {
    "type 2 diabetes": ["type 2 diabetes", "type ii diabetes", "t2d", "t2dm", "type 2 diabetic",
                        "diabetes mellitus, type 2", "adult onset diabetes"],
    "type 1 diabetes": ["type 1 diabetes", "type i diabetes", "t1d", "t1dm", "juvenile diabetes"],
    "breast cancer": ["breast cancer", "breast carcinoma", "breast neoplasm", "breast tumor",
                      "her2", "triple negative", "tnbc"],
    "lung cancer": ["lung cancer", "nsclc", "non-small cell lung", "small cell lung", "lung carcinoma"],
    "prostate cancer": ["prostate cancer", "prostate carcinoma", "prostatic neoplasm"],
    "asthma": ["asthma", "asthmatic"],
    "copd": ["copd", "chronic obstructive pulmonary", "emphysema", "chronic bronchitis"],
    "alzheimer's disease": ["alzheimer", "alzheimers", "alzheimer's", "dementia", "memory loss",
                            "mild cognitive impairment", "cognitive decline"],
    "parkinson's disease": ["parkinson", "parkinsons", "parkinson's"],
    "depression": ["depression", "depressive", "depressed", "major depressive disorder", "mdd"],
    "anxiety": ["anxiety", "generalized anxiety", "panic disorder"],
    "heart failure": ["heart failure", "congestive heart failure", "chf", "hfref", "hfpef",
                      "weak heart", "cardiac failure"],
    "hypertension": ["hypertension", "high blood pressure"],
    "obesity": ["obesity", "obese", "overweight"],
    "rheumatoid arthritis": ["rheumatoid arthritis"],
    "migraine": ["migraine", "migraines"],
    "multiple sclerosis": ["multiple sclerosis"],
    "crohn's disease": ["crohn", "crohn's", "crohns"],
}

# A bare "diabetes" (no type) maps to type 2, by far the most common form in adults.
AMBIGUOUS_CONDITIONS: dict[str, str] = {"diabetes": "type 2 diabetes", "diabetic": "type 2 diabetes"}

US_STATES: dict[str, str] = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "FL": "Florida", "GA": "Georgia",
    "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa",
    "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland",
    "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi",
    "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire",
    "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York", "NC": "North Carolina",
    "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania",
    "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee",
    "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming", "DC": "District of Columbia",
}

# A few big cities so "near Boston" works without a geocoder.
US_CITIES: dict[str, str] = {
    "new york city": "New York", "nyc": "New York", "los angeles": "California",
    "san francisco": "California", "san diego": "California", "chicago": "Illinois",
    "houston": "Texas", "dallas": "Texas", "austin": "Texas", "boston": "Massachusetts",
    "seattle": "Washington", "miami": "Florida", "atlanta": "Georgia", "denver": "Colorado",
    "phoenix": "Arizona", "philadelphia": "Pennsylvania", "pittsburgh": "Pennsylvania",
    "detroit": "Michigan", "minneapolis": "Minnesota", "baltimore": "Maryland",
    "cleveland": "Ohio", "columbus": "Ohio", "nashville": "Tennessee", "portland": "Oregon",
}

COUNTRIES: dict[str, str] = {
    "united states": "United States", "usa": "United States", "u.s.": "United States",
    "us": "United States", "america": "United States", "canada": "Canada",
    "united kingdom": "United Kingdom", "uk": "United Kingdom", "england": "United Kingdom",
    "france": "France", "germany": "Germany", "italy": "Italy", "spain": "Spain",
    "china": "China", "japan": "Japan", "south korea": "South Korea", "korea": "South Korea",
    "india": "India", "australia": "Australia", "brazil": "Brazil", "mexico": "Mexico",
    "egypt": "Egypt", "sweden": "Sweden", "belgium": "Belgium", "finland": "Finland",
    "poland": "Poland", "netherlands": "Netherlands", "kazakhstan": "Kazakhstan",
}

CANADIAN_CITIES: dict[str, str] = {"toronto": "Ontario", "vancouver": "British Columbia",
                                   "montreal": "Quebec", "ottawa": "Ontario", "calgary": "Alberta"}

# Medical jargon -> plain words, used when simplifying eligibility text.
GLOSSARY: dict[str, str] = {
    "HbA1c": "HbA1c (average blood sugar over about 3 months)",
    "eGFR": "eGFR (a measure of kidney function)",
    "BMI": "BMI (body mass index, weight compared with height)",
    "ECOG": "ECOG score (how well you can manage daily activities)",
    "informed consent": "agreeing in writing to take part",
    "contraception": "birth control",
    "lactating": "breastfeeding",
    "myocardial infarction": "heart attack",
    "hepatic": "liver",
    "renal": "kidney",
    "malignancy": "cancer",
    "metastatic": "that has spread to other parts of the body",
    "comorbidity": "other health condition",
    "LVEF": "LVEF (how well the heart pumps)",
    "FEV1": "FEV1 (how much air you can breathe out in one second)",
    "MMSE": "MMSE (a short memory test)",
}


def display_name(condition: str) -> str:
    """'alzheimer's disease' -> "Alzheimer's disease"; 'copd' -> 'COPD'."""
    special = {"copd": "COPD", "alzheimer's disease": "Alzheimer's disease",
               "parkinson's disease": "Parkinson's disease", "crohn's disease": "Crohn's disease"}
    return special.get(condition, condition)
