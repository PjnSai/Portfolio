"""Admin routes for sections, items and the trash. All need a signed-in session;
permanent deletion goes through the vital-action routes instead."""

from django.db import transaction
from django.http import JsonResponse

from core import content, deploy, pages, responses, serializers
from core.authz import Level, admin_route
from core.models import Revision, Section, SectionItem

POST = ("POST",)
READ_EDIT = ("GET", "PATCH")


def _valid(serializer_class, data, **kwargs):
    """(validated data, None) or (None, the 400 response to send)."""
    serializer = serializer_class(data=data, **kwargs)
    if serializer.is_valid():
        return serializers.as_json(serializer.validated_data), None
    return None, responses.invalid(serializer.errors)


def _live_section(section_id):
    return Section.objects.filter(id=section_id, trashed_at=None).first()


def _live_item(item_id):
    return SectionItem.objects.filter(
        id=item_id, trashed_at=None, section__trashed_at=None
    ).first()


def _when(value):
    return value.isoformat() if value else None


def _section_summary(section):
    return {
        "id": str(section.id),
        "type": section.type,
        "title": section.draft.get("title", ""),
        "visible": section.visible,
        "position": section.position,
        "holds_items": content.holds_items(section),
        "published_at": _when(section.published_at),
        # The published choice, as the list says where a section is, not where
        # its draft would put it.
        "placement": section.published.get("placement"),
    }


def _section_detail(section):
    return {
        **_section_summary(section),
        "draft": section.draft,
        "unpublished_changes": content.unpublished_changes(section),
        "privacy_warnings": content.publish_warnings(section),
    }


def _item(item):
    return {
        "id": str(item.id),
        "section": str(item.section_id),
        "visible": item.visible,
        "position": item.position,
        "label": content.item_label(item),
        "slug": item.slug,
        "data": item.draft,
    }


def _page(request, rows, describe):
    number = pages.requested_page(request.GET)
    if number is None:
        return responses.bad_request()
    return JsonResponse(pages.page_of(rows, number, describe))


def _refused(action, *args):
    try:
        action(*args)
    except content.Refused:
        return responses.conflict()
    return None


# Sections


@admin_route(Level.SESSION, methods=("GET", "POST"))
def sections(request):
    if request.method == "GET":
        return _page(request, content.live_sections(), _section_summary)
    data, error = _valid(serializers.NewSection, request.json)
    if error:
        return error
    try:
        section = content.add_section(data["type"], data["title"])
    except content.Refused:
        return responses.conflict()
    return JsonResponse(_section_detail(section), status=201)


@admin_route(Level.SESSION, methods=POST)
def sections_reorder(request):
    data, error = _valid(serializers.Order, request.json)
    if error:
        return error
    if not content.reorder(content.live_sections(), data["ids"], "sections_reordered"):
        return responses.bad_request()
    deploy.went_live("sections_reordered")
    return JsonResponse({})


@admin_route(Level.SESSION, methods=READ_EDIT)
def section(request, section_id):
    found = _live_section(section_id)
    if found is None:
        return responses.not_found()
    if request.method == "PATCH":
        # Fields not sent keep their value; the whole result is checked, so a
        # partial edit cannot leave out something the shape requires.
        shape = serializers.SECTION_SHAPES[found.type]
        draft, error = _valid(shape, {**found.draft, **request.json})
        if error:
            return error
        content.edit_section(found, draft)
    return JsonResponse(_section_detail(found))


@admin_route(Level.SESSION, methods=POST)
def section_visibility(request, section_id):
    found = _live_section(section_id)
    if found is None:
        return responses.not_found()
    data, error = _valid(serializers.Visibility, request.json)
    if error:
        return error
    content.set_visible(found, data["visible"])
    deploy.went_live("section_visibility")
    return JsonResponse(_section_summary(found))


@admin_route(Level.SESSION, methods=POST)
def section_trash(request, section_id):
    found = _live_section(section_id)
    if found is None:
        return responses.not_found()
    content.trash(found)
    deploy.went_live("section_trashed")
    return JsonResponse({})


@admin_route(Level.SESSION, methods=POST)
def section_restore(request, section_id):
    found = Section.objects.filter(id=section_id).first()
    if found is None:
        return responses.not_found()
    with transaction.atomic():
        refusal = _refused(content.restore, found)
    if refusal:
        return refusal
    deploy.went_live("section_restored")
    return JsonResponse(_section_summary(found))


@admin_route(Level.SESSION, methods=POST)
def section_publish(request, section_id):
    found = _live_section(section_id)
    if found is None:
        return responses.not_found()
    refusal = _privacy_check(request, content.publish_warnings(found))
    return refusal or _published(content.publish(found), "section_published")


def _published(version, reason):
    """The publish is saved first, so a failed purge or build cannot undo it."""
    live = deploy.go_live(reason)
    body = {"version": version, "cache_purged": live.purged}
    if live.capped:
        body["build_capped"] = True
    return JsonResponse(body)


def _privacy_check(request, warnings):
    """None to go ahead, or the response that stops the publish."""
    data, error = _valid(serializers.Publish, request.json)
    if error:
        return error
    if warnings and not data["confirm"]:
        return responses.privacy_check(warnings)
    return None


@admin_route(Level.SESSION)
def section_revisions(request, section_id):
    found = _live_section(section_id)
    if found is None:
        return responses.not_found()
    rows = Revision.objects.filter(
        entity=content.REVISION, entity_id=found.id
    ).order_by("-version")
    return _page(
        request,
        rows,
        lambda revision: {
            "version": revision.version,
            "created_at": _when(revision.created_at),
            "title": revision.data["section"].get("title", ""),
            "items": len(revision.data["items"]),
        },
    )


@admin_route(Level.SESSION, methods=POST)
def section_revision_restore(request, section_id, version):
    found = _live_section(section_id)
    if found is None or not content.restore_version(found, version):
        return responses.not_found()
    return JsonResponse(_section_detail(found))


# Items


@admin_route(Level.SESSION, methods=("GET", "POST"))
def section_items(request, section_id):
    found = _live_section(section_id)
    if found is None:
        return responses.not_found()
    if request.method == "GET":
        return _page(request, content.live_items(found), _item)
    body, error = _valid(serializers.ItemBody, request.json)
    if error:
        return error
    shape = content.ITEM_TYPES.get(found.type)
    if shape is None:
        return responses.conflict()
    data, error = _valid(shape, body["data"])
    if error:
        return error
    try:
        item = content.add_item(found, data)
    except content.Refused:
        return responses.conflict()
    return JsonResponse(_item(item), status=201)


@admin_route(Level.SESSION, methods=POST)
def section_items_reorder(request, section_id):
    found = _live_section(section_id)
    if found is None:
        return responses.not_found()
    data, error = _valid(serializers.Order, request.json)
    if error:
        return error
    moved = content.reorder(
        content.live_items(found), data["ids"], "items_reordered", section=str(found.id)
    )
    return JsonResponse({}) if moved else responses.bad_request()


@admin_route(Level.SESSION, methods=READ_EDIT)
def item(request, item_id):
    found = _live_item(item_id)
    if found is None:
        return responses.not_found()
    if request.method == "PATCH":
        body, error = _valid(serializers.ItemBody, request.json)
        if error:
            return error
        data, error = _valid(content.ITEM_TYPES[found.section.type], body["data"])
        if error:
            return error
        content.edit_item(found, data)
    return JsonResponse(_item(found))


@admin_route(Level.SESSION, methods=POST)
def item_visibility(request, item_id):
    found = _live_item(item_id)
    if found is None:
        return responses.not_found()
    data, error = _valid(serializers.Visibility, request.json)
    if error:
        return error
    content.set_visible(found, data["visible"])
    return JsonResponse(_item(found))


@admin_route(Level.SESSION, methods=POST)
def item_trash(request, item_id):
    found = _live_item(item_id)
    if found is None:
        return responses.not_found()
    content.trash(found)
    return JsonResponse({})


@admin_route(Level.SESSION, methods=POST)
def item_restore(request, item_id):
    found = SectionItem.objects.filter(id=item_id).select_related("section").first()
    if found is None:
        return responses.not_found()
    with transaction.atomic():
        refusal = _refused(content.restore, found)
    return refusal or JsonResponse(_item(found))


# Trash


@admin_route(Level.SESSION)
def trash(request):
    return _page(
        request,
        content.trashed(),
        lambda entry: {
            **entry,
            "trashed_at": _when(entry["trashed_at"]),
            "purge_after": _when(content.purge_after(entry["trashed_at"])),
        },
    )


# Site settings


def _settings(row):
    return {
        "draft": row.draft,
        "published_at": _when(row.published_at),
        "unpublished_changes": content.settings_unpublished(row),
        "privacy_warnings": content.settings_warnings(row),
        "purge_failed_at": _when(row.purge_failed_at),
    }


@admin_route(Level.SESSION, methods=READ_EDIT)
def site_settings(request):
    row = content.site_settings()
    if request.method == "PATCH":
        draft, error = _valid(serializers.Settings, {**row.draft, **request.json})
        if error:
            return error
        content.edit_settings(row, draft)
    return JsonResponse(_settings(row))


@admin_route(Level.SESSION, methods=POST)
def site_settings_publish(request):
    row = content.site_settings()
    refusal = _privacy_check(request, content.settings_warnings(row))
    if refusal:
        return refusal
    try:
        version = content.publish_settings(row)
    except content.Refused as refused:
        return responses.conflict(refused.args[0])
    return _published(version, "settings_published")
