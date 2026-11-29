---
name: bifang-package-rust-cli
description: 在项目确认的宿主构建并核验 Rust CLI 可分发制品，适用于显式打包和候选验收。
---

# 打包 Rust CLI

确认目标二进制、源码版本、系统和架构。先按 [CLI 适配器](../desktop-add-cli-adapter/SKILL.md) 核对直接相关回归。用项目已有的构建入口。若项目采用常规 Cargo 布局，可运行 `cargo build --release -p <package> --bin <binary>`，已跟踪锁文件时追加 `--locked`。其他宿主或目标以本次已确认的交付范围为准。

从本次 Cargo 输出识别实际二进制及配置的产物目录，核对真实架构、版本、文件摘要及关闭 stdin 后的 CLI 行为。按项目分发要求封装二进制和声明文件，并在导出的字节上复核。报告源码、制品、摘要与真实执行环境。
