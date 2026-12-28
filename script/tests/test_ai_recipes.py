"""过期或缺失的已发布配方必须先失败，避免被复制到文档之外。"""
import json
from pathlib import Path
import runpy
import tempfile
import unittest

fragments = runpy.run_path(str(Path(__file__).resolve().parents[1] / "check-ai-recipes"))["fragments"]


class PublishedRecipes(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "client/examples/ai_recipes").mkdir(parents=True)
        (self.root / "source.rs").write_text("fn main() {}\n", encoding="utf-8")
        (self.root / "client/examples/ai_recipes/recipes.json").write_text(
            json.dumps(
                [
                    {
                        "id": "startup",
                        "source": "source.rs",
                        "documents": ["guide.md"],
                        "trust": "Tested consumer recipe",
                    }
                ]
            ),
            encoding="utf-8",
        )
        (self.root / "guide.md").write_text(
            "Before\n<!-- recipe:startup:start -->\n```rust\nfn main() {}\n```\n<!-- recipe:startup:end -->\nAfter\n",
            encoding="utf-8",
        )

    def test_changed_source_rejects_stale_published_code(self):
        self.assertEqual(fragments(self.root), 1)
        (self.root / "source.rs").write_text("fn main() { run(); }\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "startup 配方已过期"):
            fragments(self.root)
        fragments(self.root, sync=True)
        self.assertEqual(fragments(self.root), 1)
        text = (self.root / "guide.md").read_text(encoding="utf-8")
        self.assertTrue(text.startswith("Before\n"))
        self.assertTrue(text.endswith("After\n"))
        self.assertIn("fn main() { run(); }", text)

    def test_removed_or_duplicate_markers_cannot_silently_drop_coverage(self):
        for text in [
            "No recipe",
            "<!-- recipe:startup:start --><!-- recipe:startup:start --><!-- recipe:startup:end -->",
        ]:
            (self.root / "guide.md").write_text(text, encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "缺少或重复"):
                fragments(self.root)

    def test_empty_inventory_cannot_report_success(self):
        (self.root / "client/examples/ai_recipes/recipes.json").write_text("[]", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "配方清单为空"):
            fragments(self.root)

    def test_invalid_trust_label_is_rejected(self):
        self._write_inventory(trust="Contextual fragment")
        with self.assertRaisesRegex(ValueError, "信任标签无效"):
            fragments(self.root)

    def test_duplicate_recipe_ids_are_rejected(self):
        recipe = {
            "id": "startup",
            "source": "source.rs",
            "documents": ["guide.md"],
            "trust": "Tested consumer recipe",
        }
        (self.root / "client/examples/ai_recipes/recipes.json").write_text(
            json.dumps([recipe, recipe]), encoding="utf-8"
        )
        with self.assertRaisesRegex(ValueError, "配方 id 重复：startup"):
            fragments(self.root)

    def test_missing_recipe_destination_is_rejected(self):
        self._write_inventory(documents=[])
        with self.assertRaisesRegex(ValueError, "缺少发布目标"):
            fragments(self.root)
        self._write_inventory(documents=["missing.md"])
        with self.assertRaisesRegex(ValueError, "缺少发布目标：missing.md"):
            fragments(self.root)

    def _write_inventory(self, **overrides):
        recipe = {
            "id": "startup",
            "source": "source.rs",
            "documents": ["guide.md"],
            "trust": "Tested consumer recipe",
        }
        recipe.update(overrides)
        (self.root / "client/examples/ai_recipes/recipes.json").write_text(
            json.dumps([recipe]), encoding="utf-8"
        )


if __name__ == "__main__":
    unittest.main()
