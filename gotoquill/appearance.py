"""Versioned signer appearance. Dates and printed names always use black.

Absent appearance means legacy input; never recolor its PNG or saved ink.
"""
import json

INK_PALETTE = {"black": (17, 17, 17), "blue": (21, 62, 117), "navy": (11, 26, 74),
               "green": (20, 83, 45), "burgundy": (122, 31, 43)}
DEFAULT_INK = "black"
PEN_THICKNESS = {"thin": 0.55, "medium": 1, "bold": 1.6}
DEFAULT_THICKNESS = "medium"


def pen_scale(appearance=None):
    return PEN_THICKNESS[(appearance or {}).get("pen_thickness", DEFAULT_THICKNESS)]


def read_appearance(value):
    if value is None:
        return None
    if (not isinstance(value, dict) or not {"version", "ink_color"} <= set(value)
            or set(value) - {"version", "ink_color", "pen_thickness"}
            or type(value["version"]) is not int or value["version"] != 1
            or not isinstance(value["ink_color"], str) or value["ink_color"] not in INK_PALETTE
            or ("pen_thickness" in value and
                (not isinstance(value["pen_thickness"], str) or value["pen_thickness"] not in PEN_THICKNESS))):
        raise ValueError("Invalid appearance")
    return value


def proof_message_v3(rid, doc_sha, sig_sha, initials_sha, obj, placements, consent_text):
    return json.dumps(["gotoquill/v3", rid, doc_sha, obj.get("decision") or "sign", sig_sha, initials_sha,
                       obj.get("method") or "", obj.get("typed_name") or "", obj.get("signer_name") or "",
                       obj.get("client_timestamp") or "", obj.get("consent") is True, consent_text,
                       placements, obj.get("decline_reason") or "", obj.get("appearance"), obj.get("initials_text") or ""],
                      sort_keys=True, separators=(",", ":"), ensure_ascii=False)
