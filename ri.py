import csv
import requests
from datetime import datetime, timedelta

# --- CONFIG ---
DOMAIN = "https://atlanticcountyinstituteofthelpdesk.freshservice.com"
API_KEY = "VBrhSjBF41BNLXBqlCUd"
WORKSPACE_ID = 2
auth = (API_KEY, "X")
TICKET_LABELS = ("CB-EXCHANGE", "CB-REPLACEMENT")

three_hundred_sixty_five_days_ago = (datetime.now() - timedelta(days=365)).strftime('%Y-%m-%d')

def get_ticket_ids():
    url = f"{DOMAIN}/api/v2/tickets/filter"
    query_str = f"\"created_at:<'{three_hundred_sixty_five_days_ago}'\""
    
    all_tickets = []
    page = 1
    
    print(f"Fetching tickets created before {three_hundred_sixty_five_days_ago}...")
    
    while True:
        params = {
            "workspace_id": WORKSPACE_ID,
            "query": query_str,
            "per_page": 100,
            "page": page
        }
        
        print(f" -> Checking page {page}...")
        res = requests.get(url, auth=auth, params=params)
        
        if res.status_code != 200:
            print(f"Error: {res.status_code} - {res.text}")
            break

        data = res.json()
        tickets = data.get('tickets', [])
        
        if not tickets:
            break
            
        all_tickets.extend(tickets)
        
        # If we got fewer results than per_page, we've reached the last page
        if len(tickets) < 100:
            break
            
        page += 1

    # Filter locally for both the old and new replacement labels.
    target_ids = [
        t['id'] for t in all_tickets
        if any(label in str(t.get('subject', '')).upper() for label in TICKET_LABELS)
    ]
    
    with open('ticket_ids.csv', mode='w', newline='') as file:
        writer = csv.writer(file)
        writer.writerow(['ticket_id']) # Header
        for tid in target_ids:
            writer.writerow([tid])

    print(f"Success! Found {len(target_ids)} matching tickets from {len(all_tickets)} total fetched. IDs saved to ticket_ids.csv")

if __name__ == "__main__":
    get_ticket_ids()