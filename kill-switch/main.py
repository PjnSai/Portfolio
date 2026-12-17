import base64
import json
import os

import functions_framework
from google.cloud import billing_v1

PROJECT_ID = os.environ["TARGET_PROJECT"]


def log(severity, message):
    print(json.dumps({"severity": severity, "message": message}), flush=True)


@functions_framework.cloud_event
def stop_billing(cloud_event):
    try:
        raw = base64.b64decode(cloud_event.data["message"]["data"]).decode("utf-8")
        data = json.loads(raw)
        cost = float(data["costAmount"])
        budget = float(data["budgetAmount"])
    except Exception as error:
        log("ERROR", f"Unreadable budget message, nothing done: {type(error).__name__}")
        return
    log("WARNING", f"Budget message: cost {cost}, budget {budget}")
    if budget <= 0 or cost < budget:
        log("INFO", "Under budget, nothing done.")
        return
    if os.environ.get("SIMULATE", "true").lower() != "false":
        log("CRITICAL", "Billing disabled. (Simulated)")
        return
    client = billing_v1.CloudBillingClient()
    name = f"projects/{PROJECT_ID}"
    if not client.get_project_billing_info(name=name).billing_enabled:
        log("CRITICAL", "Billing was already disabled.")
        return
    client.update_project_billing_info(
        name=name,
        project_billing_info=billing_v1.ProjectBillingInfo(billing_account_name=""),
    )
    log("CRITICAL", f"Billing disabled for {PROJECT_ID}.")
