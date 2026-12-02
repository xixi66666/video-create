"""Read actual video-track durations and report missing motion before rendering."""
import argparse
import json
import math
import re
import subprocess
from pathlib import Path


def video_duration(path):
    if not path.is_file():
        return 0.0
    output = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=duration,duration_ts,time_base", "-of", "json", str(path),
    ], timeout=15)
    streams = json.loads(output)["streams"]
    if not streams:
        raise ValueError(f"{path.name} 缺少视频轨")
    try:
        duration = float(streams[0]["duration"])
    except (KeyError, ValueError):
        raise ValueError(f"无法确定 {path.name} 的视频轨时长") from None
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError(f"{path.name} 的视频轨时长无效")
    return duration


def planned_shots(episode, lines):
    number = episode["no"]
    for shot in episode["shots"]:
        dialogue = [line for line in lines if line["episode"] == number and line["shot"] == shot["id"]]
        # 前后各留 0.45 秒，句间保留 0.28 秒。无对白镜头沿用 4.6 秒叙事节拍。
        duration = 0.9 + sum(line["duration"] for line in dialogue) + 0.28 * (len(dialogue) - 1) if dialogue else 4.6
        yield shot, dialogue, math.ceil(duration * 24 - 1e-9) / 24


def episode_coverage(episode, lines, clips, legacy_target=None):
    plan = list(planned_shots(episode, lines))
    wanted = [duration for _, _, duration in plan]
    if legacy_target is not None:
        natural = [max(6.0, (0.9 + sum(line["duration"] + 0.28 for line in dialogue)) if dialogue else 4.6)
                   for _, dialogue, _ in plan]
        multiplier = max(1.0, legacy_target / sum(natural))
        wanted = [round(duration * multiplier, 2) for duration in natural]
    scores = []
    for (shot, _, _), target in zip(plan, wanted):
        duration = video_duration(clips / (shot["id"] + ".mp4"))
        scores.append({"shotId": shot["id"], "targetSeconds": round(target, 3),
                       "sourceVideoSeconds": round(duration, 3),
                       "uncoveredSeconds": round(max(0.0, target - duration), 3)})
    return scores


def selected_shot_sections(plan, episode, project_id, track_id="V1"):
    if plan.get("schemaVersion") != 3 or plan.get("projectId") != project_id:
        raise ValueError("画面采用方案版本无效，或不属于当前作品")
    shot_ids = {shot["id"] for shot in episode["shots"]}
    needs = {need["id"]: need["shotId"] for need in plan["needs"]
             if need.get("productionNodeId") == "N27" and need.get("shotId") in shot_ids}
    candidates = {candidate["id"]: candidate for candidate in plan["candidates"]}
    sections = {shot_id: [] for shot_id in shot_ids}
    for placement in plan["placements"]:
        shot_id = needs.get(placement.get("needId"))
        if not shot_id or not placement.get("active") or placement.get("purpose") != "TIMELINE" or placement.get("trackId") != track_id:
            continue
        candidate = candidates.get(placement.get("candidateId"), {})
        if candidate.get("mediaKind") != "VIDEO" or candidate.get("needId") != placement.get("needId"):
            raise ValueError(f"{shot_id} 的主画面轨需要采用本镜头的视频候选")
        ref, checksum = candidate.get("fileRef", ""), candidate.get("sha256", "")
        if not re.fullmatch(r"/api/v1/files/[A-Za-z0-9_-]{1,64}", ref) or not re.fullmatch(r"[a-f0-9]{64}", checksum):
            raise ValueError(f"{shot_id} 缺少可核对的原件引用与 SHA-256")
        source_in, source_out = placement["sourceInMs"], placement["sourceOutMs"]
        start, end = placement["targetStartMs"], placement["targetEndMs"]
        if any(type(value) is not int for value in (source_in, source_out, start, end)) or min(source_in, start) < 0 \
                or source_out <= source_in or end - start != source_out - source_in:
            raise ValueError(f"{shot_id} 的采用区间不符合原速剪辑")
        sections[shot_id].append((start, end, source_in, source_out, ref, checksum))
    for shot_id, items in sections.items():
        items.sort(key=lambda item: item[0])
        if any(current[0] != previous[1] for previous, current in zip(items, items[1:])):
            raise ValueError(f"{shot_id} 的视频采用区间有空档或重叠")
    return sections


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="包含 series.json、lines.json 和 clips 的制作目录")
    parser.add_argument("--legacy-target", type=float, help="按旧流程的正片总目标测算缺口")
    args = parser.parse_args()
    root = args.directory
    episodes = json.loads((root / "series.json").read_text(encoding="utf-8"))["episodes"]
    lines = json.loads((root / "lines.json").read_text(encoding="utf-8"))
    rows = []
    for episode in episodes:
        shots = episode_coverage(episode, lines, root / "clips", args.legacy_target)
        rows.append({"episode": episode["no"], "shots": shots,
                     "uncoveredSeconds": round(sum(shot["uncoveredSeconds"] for shot in shots), 2)})
    print(json.dumps(rows, ensure_ascii=False, indent=2))
    return 1 if any(row["uncoveredSeconds"] > 0 for row in rows) else 0


if __name__ == "__main__":
    raise SystemExit(main())
