"""These deterministic operations use only the Python standard library."""
def option(args, name):
    for pos, value in enumerate(args):
        if value == name and pos + 1 < len(args):
            return args[pos + 1]
    return None

def prepare(cache, config, kind, args, env, repair):
    from common import workspace_path
    for flag in ('--model-dir', '--model-path', '--atom-init'):
        supplied = option(args, flag)
        if supplied:
            workspace_path(supplied)
    return [], []
