from pathlib import Path
import os
import subprocess

ROOT = Path(__file__).resolve().parents[1]
FIRMWARE = ROOT / 'esp32_test'
BUILD = FIRMWARE / '.pio' / 'host-tests'

def run(args, cwd):
    print('+', ' '.join(map(str, args)), flush=True)
    subprocess.run(args, cwd=cwd, check=True)

def main():
    BUILD.mkdir(parents=True, exist_ok=True)
    compiler = os.environ.get('CXX') or 'g++'
    for test in ('alert_engine_test', 'demo_codec_test'):
        binary = BUILD / (test + '.exe')  # The JS contract test uses this name on every OS.
        run([compiler, '-std=c++17', '-Wall', '-Wextra', '-Iinclude',
             f'test/{test}.cpp', '-o', str(binary)], FIRMWARE)
        run([str(binary)], FIRMWARE)
    run(['node', '--test', 'test/demo_protocol.test.mjs'], FIRMWARE)
    run(['node', '--test'], ROOT / 'dashboard')

if __name__ == '__main__':
    main()

