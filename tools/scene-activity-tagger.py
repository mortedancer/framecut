#!/usr/bin/env python3
"""
Scene Activity Auto-Tagger for FrameCut
=======================================
Samples video frames and uses a local vision-language model to extract
timestamped scene descriptions and semantic tags for general video content.

Usage:
    python tools/scene-activity-tagger.py /path/to/video.mp4 --interval 1.5 --max-frames 120

Requires mlx-vlm on Apple Silicon, or use the scene-vlm Node captioner with Ollama/LM Studio.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

MODEL_ID = "mlx-community/Qwen2-VL-2B-Instruct-4bit"

CANONICAL_SCENE_TAGS = [
    "unclassified",
    "interview_dialogue",
    "presentation_lecture",
    "tutorial_demo",
    "conversation_group",
    "walking_moving",
    "running_sports_action",
    "performance_stage",
    "cooking_food_prep",
    "crafting_making",
    "product_closeup",
    "landscape_nature",
    "cityscape_urban",
    "indoor_workspace",
    "outdoor_environment",
    "crowd_event",
    "celebration_ceremony",
    "travel_transport",
    "close_up_face",
    "wide_establishing_shot",
    "b_roll_detail",
    "title_card_graphics",
    "transition_montage",
    "night_scene",
    "daylight_scene",
]

SYNONYMS = {
    "interview_dialogue": ["interview", "dialogue", "talking head", "podcast", "speaker"],
    "presentation_lecture": ["presentation", "lecture", "keynote", "seminar", "slides"],
    "tutorial_demo": ["tutorial", "how to", "demo", "walkthrough", "instruction"],
    "conversation_group": ["group discussion", "meeting", "panel", "conversation"],
    "walking_moving": ["walking", "strolling", "moving through", "on foot"],
    "running_sports_action": ["running", "sports", "athletic", "workout", "training"],
    "performance_stage": ["performance", "concert", "stage", "dance", "live show"],
    "cooking_food_prep": ["cooking", "kitchen", "recipe", "food prep", "chef"],
    "crafting_making": ["crafting", "making", "diy", "workshop", "building"],
    "product_closeup": ["product", "unboxing", "gadget", "device", "item detail"],
    "landscape_nature": ["landscape", "nature", "mountain", "forest", "scenic"],
    "cityscape_urban": ["city", "urban", "street", "skyline", "downtown"],
    "indoor_workspace": ["indoor", "office", "workspace", "studio interior"],
    "outdoor_environment": ["outdoor", "outside", "park", "garden", "open air"],
    "crowd_event": ["crowd", "audience", "festival", "gathering", "stadium"],
    "celebration_ceremony": ["celebration", "ceremony", "wedding", "graduation"],
    "travel_transport": ["travel", "transport", "airport", "train", "journey"],
    "close_up_face": ["close up face", "portrait", "face shot", "headshot"],
    "wide_establishing_shot": ["wide shot", "establishing", "panoramic", "overview"],
    "b_roll_detail": ["b roll", "cutaway", "detail shot", "insert"],
    "title_card_graphics": ["title card", "graphics", "text overlay", "lower third"],
    "transition_montage": ["montage", "transition", "quick cuts", "highlight reel"],
    "night_scene": ["night", "evening", "dark", "low light", "neon"],
    "daylight_scene": ["daylight", "daytime", "bright", "sunlit", "morning"],
}

SYSTEM_PROMPT = f"""You are a professional video scene analyzer. Identify the dominant scene type or activity in each frame.
Use ONLY tags from this canonical list when possible:
{', '.join(CANONICAL_SCENE_TAGS)}

Respond with ONLY valid JSON:
{{
  "description": "short neutral description of the main visible scene (max 18 words)",
  "acts": ["canonical_tag_or_empty"],
  "intensity": 0.0-1.0
}}
Keep descriptions factual, neutral, and family-friendly."""


def downscale_to_canonical(description: str, raw_tags: list, last_tag: str | None = None) -> list[str]:
    text = (description or "").lower() + " " + " ".join(str(t) for t in (raw_tags or [])).lower()
    scores: dict[str, float] = {}
    for tag in CANONICAL_SCENE_TAGS:
        if tag == "unclassified":
            continue
        score = 0.0
        tag_text = tag.replace("_", " ")
        if tag_text in text or tag in text:
            score += 3
        for syn in SYNONYMS.get(tag, []):
            if syn in text:
                score += 2
        scores[tag] = score

    sorted_tags = sorted(scores.items(), key=lambda x: x[1], reverse=True)
    if not sorted_tags or sorted_tags[0][1] < 1:
        return ["unclassified"]

    best_tag, best_score = sorted_tags[0]
    if last_tag and last_tag in scores and last_tag != best_tag:
        last_score = scores[last_tag]
        if last_score >= 1 and (best_score - last_score) < 1.6:
            best_tag = last_tag

    result = [best_tag]
    if len(sorted_tags) > 1:
        second_tag, second_score = sorted_tags[1]
        if second_score >= best_score - 1.2 and second_tag != best_tag:
            result.append(second_tag)
    return result


def extract_frames(video_path: str, interval: float, max_frames: int) -> list[tuple[float, Path]]:
    tmp = Path(tempfile.mkdtemp(prefix="framecut-scene-"))
    frames: list[tuple[float, Path]] = []
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", video_path],
        capture_output=True, text=True, check=False
    )
    duration = float(probe.stdout.strip() or "0")
    t = 0.0
    idx = 0
    while t < duration and idx < max_frames:
        out = tmp / f"frame_{idx:04d}.jpg"
        res = subprocess.run(
            ["ffmpeg", "-ss", f"{t:.3f}", "-i", video_path, "-frames:v", "1", "-q:v", "3", "-y", str(out)],
            capture_output=True, check=False
        )
        if res.returncode == 0 and out.exists():
            frames.append((t, out))
        t += interval
        idx += 1
    return frames


def merge_activities(activities: list[dict], interval: float) -> list[dict]:
    if not activities:
        return []
    merged = []
    current = {**activities[0], "start": activities[0]["time"], "end": activities[0]["time"] + interval}
    for act in activities[1:]:
        same = act.get("tags") == current.get("tags")
        if same and (act["time"] - current["end"]) < 3.0:
            current["end"] = act["time"] + interval
            if len(act.get("text", "")) > len(current.get("text", "")):
                current["text"] = act["text"]
        else:
            merged.append(current)
            current = {**act, "start": act["time"], "end": act["time"] + interval}
    merged.append(current)
    return merged


def main() -> int:
    parser = argparse.ArgumentParser(description="Scene activity auto-tagger for FrameCut")
    parser.add_argument("video", help="Path to video file")
    parser.add_argument("--interval", type=float, default=1.5, help="Seconds between frame samples")
    parser.add_argument("--max-frames", type=int, default=120, help="Maximum frames to analyze")
    args = parser.parse_args()

    try:
        from mlx_vlm import load, generate
        from mlx_vlm.prompt_utils import apply_chat_template
        from mlx_vlm.utils import load_config
    except ImportError:
        print(json.dumps([]))
        print("mlx-vlm not available. Use scene-vlm captioner with Ollama/LM Studio instead.", file=sys.stderr)
        return 1

    frames = extract_frames(args.video, args.interval, args.max_frames)
    if not frames:
        print(json.dumps([]))
        return 0

    model, processor = load(MODEL_ID)
    config = load_config(MODEL_ID)

    activities = []
    last_tag = None
    for t, frame_path in frames:
        prompt = apply_chat_template(processor, SYSTEM_PROMPT, "Analyze this video frame for scene content.")
        try:
            output = generate(model, processor, str(frame_path), prompt, verbose=False, max_tokens=300, temp=0.08)
            content = str(output).strip()
            content = re.sub(r"^```json\s*|\s*```$", "", content).strip()
            data = json.loads(content)
        except Exception:
            data = {"description": "scene activity", "acts": [], "intensity": 0.5}

        canonical = downscale_to_canonical(data.get("description", ""), data.get("acts", []), last_tag)
        if canonical and canonical[0] != "unclassified":
            last_tag = canonical[0]

        activities.append({
            "time": t,
            "text": data.get("description", "scene activity"),
            "tags": canonical,
            "action": canonical[0] if canonical[0] != "unclassified" else "scene_activity",
            "salience": float(data.get("intensity", 0.75)),
        })

    cues = []
    for seg in merge_activities(activities, args.interval):
        cues.append({
            "start": round(seg["start"], 3),
            "end": round(seg["end"], 3),
            "text": seg.get("text", "scene activity"),
            "tags": seg.get("tags", ["unclassified"]),
            "action": seg.get("action", "scene_activity"),
            "salience": seg.get("salience", 0.75),
        })

    print(json.dumps(cues))
    print(f"\nProduced {len(cues)} timed scene intervals.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())