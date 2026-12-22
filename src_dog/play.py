#!/usr/bin/env python3
"""键盘遥控简化轮足狗：后腿差速 + 腿姿态预设。无 RL。"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import mujoco
import mujoco.viewer

HERE = Path(__file__).resolve().parent
MODEL = HERE / "robot.xml"

# 腿 position 执行器顺序与 ctrl 前 6 维一致
POSE_STAND = (0.2, 0.2, -0.1, 0.65, -0.1, 0.65)
POSE_CROUCH = (0.5, 0.5, -0.9, 1.6, -0.9, 1.6)
POSE_LOOK_UP = (-0.35, -0.35, -0.2, 0.5, -0.2, 0.5)

WHEEL_SPEED = 0.0
TURN_BIAS = 0.0
MAX_WHEEL = 35.0
MAX_TURN = 25.0


def apply_pose(data: mujoco.MjData, pose: tuple[float, ...]) -> None:
    for i, v in enumerate(pose):
        data.ctrl[i] = v


def main() -> None:
    if not MODEL.exists():
        print(f"Missing {MODEL}", file=sys.stderr)
        sys.exit(1)

    model = mujoco.MjModel.from_xml_path(str(MODEL))
    data = mujoco.MjData(model)

    if model.nkey > 0:
        mujoco.mj_resetDataKeyframe(model, data, 0)
    apply_pose(data, POSE_STAND)

    def key_callback(key: int) -> None:
        global WHEEL_SPEED, TURN_BIAS
        if key == 87:  # W
            WHEEL_SPEED = min(MAX_WHEEL, WHEEL_SPEED + 5.0)
        elif key == 83:  # S
            WHEEL_SPEED = max(-MAX_WHEEL, WHEEL_SPEED - 5.0)
        elif key == 65:  # A
            TURN_BIAS = min(MAX_TURN, TURN_BIAS + 4.0)
        elif key == 68:  # D
            TURN_BIAS = max(-MAX_TURN, TURN_BIAS - 4.0)
        elif key == 32:  # Space
            WHEEL_SPEED = 0.0
            TURN_BIAS = 0.0
        elif key == 49:  # 1
            apply_pose(data, POSE_STAND)
        elif key == 50:  # 2
            apply_pose(data, POSE_CROUCH)
        elif key == 51:  # 3
            apply_pose(data, POSE_LOOK_UP)

    print(__doc__)
    print("W/S 前进后退  A/D 转向  Space 停  1/2/3 站姿/趴/抬头  Q 关闭窗口退出")

    with mujoco.viewer.launch_passive(model, data, key_callback=key_callback) as viewer:
        while viewer.is_running():
            apply_pose(
                data,
                (
                    data.ctrl[0],
                    data.ctrl[1],
                    data.ctrl[2],
                    data.ctrl[3],
                    data.ctrl[4],
                    data.ctrl[5],
                ),
            )
            left = WHEEL_SPEED + TURN_BIAS
            right = WHEEL_SPEED - TURN_BIAS
            data.ctrl[6] = left
            data.ctrl[7] = right
            mujoco.mj_step(model, data)
            viewer.sync()
            time.sleep(model.opt.timestep)


if __name__ == "__main__":
    main()