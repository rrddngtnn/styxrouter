"""Exercise the documentation checker in a small disposable Git repository."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/check-docs.py'


class CheckDocsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        subprocess.run(['git', 'init', '-q'], cwd=self.root, check=True)
        self.write('package.json', '{"version":"1.2.3"}')

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding='utf-8')

    def check(self, *errors):
        result = subprocess.run([sys.executable, SCRIPT], cwd=self.root,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, int(bool(errors)), result.stderr + result.stdout)
        self.assertEqual(result.stdout.splitlines(), list(errors))

    def test_release_examples_include_code_and_any_owner(self):
        old = 'ghcr.io/example-org/styxrouter:v1.2.2'
        self.write('README.md', 'ghcr.io/team/styxrouter:v1.2.3')
        self.write('DOCKER.md', f'```sh\ndocker pull {old}\n```')
        self.write('docs/sub/install.md', old)
        self.write('CHANGELOG.md', old)
        self.check('DOCKER.md:2: image tag v1.2.2 differs from v1.2.3',
                   'docs/sub/install.md:1: image tag v1.2.2 differs from v1.2.3')

    def test_tracked_and_new_files(self):
        self.write('OTHER.md', '[broken](gone.md)\n![image](missing.png)')
        subprocess.run(['git', 'add', 'OTHER.md'], cwd=self.root, check=True)
        self.write('docs/nested/new.md', '[ref]: <not here.md>')
        self.write('apps/README.md', '[outside](missing)')
        self.write('.gitignore', 'ignored.md\n')
        self.write('ignored.md', '[ignored](missing)')
        self.check('OTHER.md:1: missing target: gone.md',
                   'OTHER.md:2: missing target: missing.png',
                   'docs/nested/new.md:1: missing target: not here.md')

    def test_duplicate_slugs_and_local_fragments(self):
        self.write('docs/a b.md', '# **Café** & `foo_bar`!\n## Run\n## Run-1\n## Run\n'
                   '[local](#run-2)\nOther heading\n===\n[here](#other-heading)')
        self.write('README.md', '[go](docs/a%20b.md#caf%C3%A9--foo_bar)')
        self.check()
        self.write('README.md', '[bad](docs/a%20b.md#run-3)\n[bad](#gone)')
        self.check('README.md:1: missing heading: docs/a%20b.md#run-3',
                   'README.md:2: missing heading: #gone')

    def test_fences_and_external_links(self):
        self.write('README.md', '````md\n```\n# Hidden\n[x](gone)\n````\n'
                   '~~~\n![img](gone)\n~~~\n`[x](gone)` [x](https://example.org/#a) '
                   '[cdn](//example.org/a) [email](mailto:a@example.org)\n[x](#hidden)')
        self.check('README.md:10: missing heading: #hidden')
