#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() >= 4 && args[1] == "--uninstall-fonts" {
        let code = fontura_lib::core::system_fonts::run_elevated_uninstall_job(
            std::path::Path::new(&args[2]),
            std::path::Path::new(&args[3]),
        );
        std::process::exit(code);
    }

    fontura_lib::run();
}
