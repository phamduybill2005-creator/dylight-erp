"""Restore task participation recorded before persistent worker assignments existed."""
from sqlalchemy import text
from sqlalchemy.orm import Session


def backfill_project_item_workers(db: Session) -> int:
    """Keep historical workers assigned across weeks and after clearing their hours.

    Only positive hours on a valid task in the same project and company count.
    The caller commits the transaction; repeated/concurrent startups are safe.
    """
    result = db.execute(text("""
        INSERT INTO project_item_workers (project_item_id, user_id)
        SELECT DISTINCT item.id, worker.id
        FROM timesheets AS hours
        JOIN project_items AS item ON item.id = hours.project_item_id
        JOIN projects AS project ON project.id = item.project_id
        JOIN users AS worker ON worker.id = hours.user_id
        WHERE hours.hours > 0
          AND hours.project_id = item.project_id
          AND hours.company_id = item.company_id
          AND worker.company_id = item.company_id
          AND project.company_id = item.company_id
          AND COALESCE(item.is_deleted, FALSE) = FALSE
        ON CONFLICT (project_item_id, user_id) DO NOTHING
    """))
    return result.rowcount
