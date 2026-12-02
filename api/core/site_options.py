"""Look-and-feel options of the public site, stored with the other site
settings. The API keeps only the slug; the web side decides what each one means.
The first value of each list is today's look, and is the default."""

CHOICES = {
    "font_pair": ("default", "fraunces-geist", "schibsted-jetbrains", "hanken-plex"),
    "heading_weight": ("default", "medium", "light"),
    "text_size": ("default", "large"),
    "border_weight": ("default", "fine", "bold"),
    "section_label": ("numbered", "plain", "none"),
    "hero_text": ("default", "compact", "large"),
}
FLAGS = ("show_stat_tiles", "show_skills_ticker", "show_side_tabs")

DEFAULTS = {
    **{name: values[0] for name, values in CHOICES.items()},
    **{name: True for name in FLAGS},
}
KEYS = tuple(DEFAULTS)
