import os

bind = f"0.0.0.0:{os.environ.get('PORT', '8000')}"
workers = 2
threads = 4
timeout = 30
# Cloud Run stops the container 10 s after asking it to stop.
graceful_timeout = 8
# Keeps the container usable with a read-only root filesystem.
worker_tmp_dir = "/dev/shm"
accesslog = "-"
errorlog = "-"
limit_request_line = 4094
limit_request_field_size = 8190
# No runtime management interface: one less thing listening.
control_socket_disable = True


def worker_exit(server, worker):
    # Write the abuse counts this worker holds before it goes (core.abuse).
    try:
        from core import abuse
    except Exception:
        return
    abuse.flush()
