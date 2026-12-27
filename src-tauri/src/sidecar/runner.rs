use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug)]
enum SidecarInvocation {
    Binary(PathBuf),
    PythonScript { python: String, script: PathBuf },
}

fn find_adjacent_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    for name in [
        "fontura-sidecar.exe",
        "fontura-sidecar-x86_64-pc-windows-msvc.exe",
        "fontura-sidecar",
    ] {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn find_dev_script() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("sidecar").join("fontura_sidecar.py"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("sidecar").join("fontura_sidecar.py"));
        }
    }
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    if let Some(repo_root) = manifest_dir.parent() {
        candidates.push(repo_root.join("sidecar").join("fontura_sidecar.py"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn command_available(bin: &str) -> bool {
    let mut cmd = Command::new(bin);
    cmd.arg("--version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

fn resolve_sidecar() -> Result<SidecarInvocation, String> {
    if let Some(binary) = find_adjacent_binary() {
        return Ok(SidecarInvocation::Binary(binary));
    }

    let Some(script) = find_dev_script() else {
        return Err(
            "Sidecar executable (fontura-sidecar.exe) not found next to Fontura, and sidecar/fontura_sidecar.py was not found."
                .to_string(),
        );
    };

    for candidate in ["python", "python3"] {
        if command_available(candidate) {
            return Ok(SidecarInvocation::PythonScript {
                python: candidate.to_string(),
                script,
            });
        }
    }

    Err("Python runtime ('python' or 'python3') not available to run sidecar/fontura_sidecar.py.".to_string())
}

pub fn run_sidecar(args: &[&str]) -> Result<Value, String> {
    let invocation = resolve_sidecar()?;
    let mut cmd = match invocation {
        SidecarInvocation::Binary(bin) => {
            let mut c = Command::new(bin);
            c.args(args);
            c
        }
        SidecarInvocation::PythonScript { python, script } => {
            let mut c = Command::new(python);
            c.arg(script).args(args);
            c
        }
    };

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to launch sidecar process: {e}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    let trimmed = stdout.trim();

    let parsed = if !trimmed.is_empty() {
        serde_json::from_str::<Value>(trimmed).ok().or_else(|| {
            trimmed
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .and_then(|last| serde_json::from_str::<Value>(last.trim()).ok())
        })
    } else {
        None
    };

    if let Some(val) = parsed {
        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
        if output.status.success() && ok {
            return Ok(val);
        }
        let err_msg = val
            .get("error")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                let s = stderr.trim();
                if s.is_empty() {
                    format!("Sidecar failed with exit code {:?}", output.status.code())
                } else {
                    s.to_string()
                }
            });
        return Err(err_msg);
    }

    let s = stderr.trim();
    if !output.status.success() {
        return Err(if s.is_empty() {
            format!(
                "Sidecar process exited with code {:?} and produced no JSON output.",
                output.status.code()
            )
        } else {
            format!("Sidecar error: {s}")
        });
    }

    Err(format!(
        "Sidecar returned invalid JSON output: {}",
        if trimmed.is_empty() { "<empty>" } else { trimmed }
    ))
}
